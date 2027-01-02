//! What this computer needs beside a recognizer so that he can talk with an AI that only knows text. It speaks for him, and it tells
//! whether somebody is done talking. The voice is Pokka (Apache-2.0, https://github.com/bgub/pokka).
//!
//! In, one line of JSON each:
//! - `{"id":1,"text":"Hallo!","language":"de","voice":"his"}` wants a sentence.
//! - `{"stop":1}`: nobody wants that one any more.
//! - `{"id":2,"sound":"…"}` wants to know whether they're done, from the last seconds at 16 kHz in Base64.
//!
//! Out: the number of the request, how many bytes follow, and then these bytes. For a sentence it's 16 kHz sound, each piece as soon as it's
//! there, and zero bytes once it's over. For the other question it's one number from 0 to 1. -1 means that something didn't work.
//! Request 0 is over once everything is loaded.
//!
//! It ends when nobody holds the other end of its input any more. So it never stays behind.

mod turn;

use std::collections::HashSet;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};

use base64::Engine;
use pokka_core::{
    chunking::default_max_tokens, default_chunk_max_steps, short_chunk_silence_samples, GenParams,
    PokkaFrontend, PokkaModel, SilenceStopMonitor, StreamSilenceTrimmer,
};
use serde::Deserialize;

/// More frames at once are a bit faster, fewer begin sooner.
const FRAMES_AT_ONCE: usize = 4;
/// A little life in his voice. With more, he stumbles now and then.
const TEMPERATURE: f32 = 0.25;
const SEED: u64 = 7;
/// Voices that he always has with him. Each one is ten seconds of speech that another model made up, in the form that this one needs. The
/// README says how to make one. `voices.computer` in `boopler/app/state.ts` has the same names.
const VOICES: [(&str, &[u8]); 3] = [
    ("jonas", include_bytes!("../voices/jonas.safetensors")),
    ("lea", include_bytes!("../voices/lea.safetensors")),
    ("vera", include_bytes!("../voices/vera.safetensors")),
];

#[derive(Deserialize)]
struct Line {
    id: Option<u32>,
    text: Option<String>,
    language: Option<String>,
    voice: Option<String>,
    sound: Option<String>,
    stop: Option<u32>,
}

struct Sentence {
    id: u32,
    text: String,
    language: String,
    voice: String,
}

/// From the model's 24 kHz to the 16 kHz of the button, piece by piece and without a seam.
struct Resampler {
    kernels: [Vec<f32>; 2],
    held: Vec<f32>,
    /// In half samples of what's held: every third one is a sample of the result.
    next: usize,
}

const REACH: usize = 24;

impl Resampler {
    fn new() -> Self {
        let cut = 0.62_f64;
        let kernel = |shift: f64| {
            let taps: Vec<f64> = (0..2 * REACH)
                .map(|at| {
                    let from = at as f64 - (REACH as f64 - 1.0) - shift;
                    let x = std::f64::consts::PI * from * cut;
                    let sinc = if x.abs() < 1e-9 { 1.0 } else { x.sin() / x };
                    let window = (std::f64::consts::PI * from / REACH as f64).cos();
                    sinc * (0.5 + 0.5 * window)
                })
                .collect();
            let sum: f64 = taps.iter().sum();
            taps.iter().map(|tap| (tap / sum) as f32).collect()
        };
        Self { kernels: [kernel(0.0), kernel(0.5)], held: vec![0.0; REACH - 1], next: 0 }
    }

    fn push(&mut self, samples: &[f32]) -> Vec<i16> {
        self.held.extend_from_slice(samples);
        let mut out = Vec::with_capacity(samples.len() * 2 / 3 + 1);
        while self.next / 2 + 2 * REACH <= self.held.len() {
            let from = self.next / 2;
            let kernel = &self.kernels[self.next % 2];
            let sum: f32 = self.held[from..from + 2 * REACH].iter().zip(kernel).map(|(a, b)| a * b).sum();
            out.push((sum.clamp(-1.0, 1.0) * 32_767.0).round() as i16);
            self.next += 3;
        }
        let used = self.next / 2;
        self.held.drain(..used);
        self.next -= used * 2;
        out
    }

    fn finish(&mut self) -> Vec<i16> {
        self.push(&[0.0; REACH])
    }
}

fn send(id: u32, bytes: Option<&[u8]>) -> io::Result<()> {
    let length = bytes.map_or(-1, |bytes| bytes.len() as i32);
    let mut out = io::stdout().lock();
    out.write_all(&id.to_le_bytes())?;
    out.write_all(&length.to_le_bytes())?;
    out.write_all(bytes.unwrap_or_default())?;
    out.flush()
}

fn send_sound(id: u32, sound: &[i16]) -> io::Result<()> {
    let bytes: Vec<u8> = sound.iter().flat_map(|sample| sample.to_le_bytes()).collect();
    send(id, Some(&bytes))
}

/// Answers the other question on a thread of its own, because somebody can stop talking while he speaks.
fn judge(turn: turn::Turn, take: mpsc::Receiver<(u32, String)>) {
    for (id, sound) in take {
        let bytes = base64::engine::general_purpose::STANDARD.decode(sound).unwrap_or_default();
        let samples: Vec<i16> = bytes.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]])).collect();
        let sent = match turn.is_over(&samples) {
            Ok(done) => send(id, Some(&done.to_le_bytes())),
            Err(why) => {
                eprintln!("{why}");
                send(id, None)
            }
        };
        if sent.is_err() {
            return;
        }
    }
}

struct Voice {
    model: PokkaModel,
    frontend: PokkaFrontend,
}

impl Voice {
    fn load(folder: &PathBuf, voices: &[(String, PathBuf)]) -> Result<Self, String> {
        let mut model = PokkaModel::from_dir(folder, false)?;
        for (name, from) in voices {
            match VOICES.iter().find(|(own, _)| from.as_os_str() == *own) {
                Some((_, bytes)) => model.add_voice_safetensors(name, bytes)?,
                None => {
                    let bytes = std::fs::read(from).map_err(|error| error.to_string())?;
                    model.add_voice_safetensors(name, &bytes)?
                }
            };
        }
        Ok(Self { model, frontend: PokkaFrontend::from_bundle_dir(folder)? })
    }

    /// `heard` gets every piece, and says whether anybody still wants the next one.
    fn say(&self, sentence: &Sentence, heard: &mut dyn FnMut(&[f32]) -> bool) -> Result<(), String> {
        let language = sentence.language.as_str();
        let variety = (language == "en").then_some("en-US");
        let (frames, latents) = self.model.resolve_voice(&sentence.voice, variety)?;
        let parts = self.frontend.split_text_for_tts(&sentence.text, language, variety, default_max_tokens(language));
        let defaults = &self.model.config.defaults;
        for (number, (part, _)) in parts.iter().enumerate() {
            let tokens = self.frontend.encode(language, part, variety);
            let settings = GenParams {
                temp: TEMPERATURE,
                eos_threshold: defaults.eos_threshold,
                steps_after_eos: defaults.steps_after_eos,
                min_steps_before_eos: defaults.min_steps_before_eos,
                max_steps: default_chunk_max_steps(tokens.len()),
                chunk_frames: FRAMES_AT_ONCE,
                seed: SEED + number as u64,
            };
            let mut trimmer = StreamSilenceTrimmer::new(120);
            let mut monitor = short_chunk_silence_samples(part, tokens.len()).map(SilenceStopMonitor::new);
            let mut goes_on = true;
            self.model.stream_until(&tokens, latents, frames, &settings, None, |sound| {
                if let Some(keep) = monitor.as_mut().and_then(|monitor| monitor.check(sound)) {
                    if let Some(trimmed) = trimmer.push(&sound[..keep]) {
                        goes_on = heard(&trimmed);
                    }
                    return false;
                }
                if let Some(trimmed) = trimmer.push(sound) {
                    goes_on = heard(&trimmed);
                }
                goes_on
            });
            if !goes_on {
                return Ok(());
            }
            if let Some(tail) = trimmer.finish() {
                if !heard(&tail) {
                    return Ok(());
                }
            }
        }
        Ok(())
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [folder, turns, voices @ ..] = arguments.as_slice() else {
        return Err("boopler-speech <folder of Pokka's model> <smart-turn.onnx> <name=jonas, lea, vera or a file>…".into());
    };
    let voices: Vec<(String, PathBuf)> = voices
        .iter()
        .filter_map(|voice| voice.split_once('=').map(|(name, path)| (name.into(), path.into())))
        .collect();
    let turns = turns.clone();
    let turn = std::thread::spawn(move || turn::Turn::load(&turns).map_err(|why| why.to_string()));
    let voice = Voice::load(&PathBuf::from(folder), &voices)?;

    // The first sentence is slower than all others. So he says one that nobody hears.
    let first = Sentence {
        id: 0,
        text: "Einen Moment.".into(),
        language: "de".into(),
        voice: voices.first().map(|(name, _)| name.clone()).unwrap_or_else(|| "de".into()),
    };
    voice.say(&first, &mut |_| true)?;
    let turn = turn.join().map_err(|_| "the other model didn't load")??;
    turn.is_over(&[0; 16_000])?;
    send(0, Some(&[]))?;

    let (ask, asked) = mpsc::channel();
    std::thread::spawn(move || judge(turn, asked));

    let stopped = Arc::new(Mutex::new(HashSet::new()));
    let (give, take) = mpsc::channel::<Sentence>();
    let marks = Arc::clone(&stopped);
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            match serde_json::from_str(&line) {
                Ok(Line { stop: Some(id), .. }) => {
                    marks.lock().unwrap().insert(id);
                }
                Ok(Line { id: Some(id), sound: Some(sound), .. }) => {
                    let _ = ask.send((id, sound));
                }
                Ok(Line { id: Some(id), text: Some(text), language: Some(language), voice: Some(voice), .. }) => {
                    let _ = give.send(Sentence { id, text, language, voice });
                }
                _ => {}
            }
        }
        // Whoever started it is gone.
        std::process::exit(0);
    });

    for sentence in take {
        let id = sentence.id;
        let is_wanted = || !stopped.lock().unwrap().contains(&id);
        let mut resampler = Resampler::new();
        let mut result = Ok(());
        if is_wanted() {
            result = voice.say(&sentence, &mut |sound| {
                let sound = resampler.push(sound);
                is_wanted() && (sound.is_empty() || send_sound(id, &sound).is_ok())
            });
        }
        match result {
            Ok(()) => {
                if is_wanted() {
                    let rest = resampler.finish();
                    if !rest.is_empty() {
                        send_sound(id, &rest)?;
                    }
                }
                send(id, Some(&[]))?;
            }
            Err(why) => {
                eprintln!("{why}");
                send(id, None)?;
            }
        }
        stopped.lock().unwrap().remove(&id);
    }
    Ok(())
}
