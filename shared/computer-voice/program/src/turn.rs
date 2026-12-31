//! Whether somebody is done, or only thinking. Smart Turn 3.2 (BSD-2-Clause, https://github.com/pipecat-ai/smart-turn) listens to how the
//! last seconds sound, in German and English and 21 other languages. It doesn't know the words.

use std::sync::Arc;

use realfft::{RealFftPlanner, RealToComplex};
use tract_onnx::prelude::*;

const RATE: usize = 16_000;
const SAMPLES: usize = 8 * RATE;
const WINDOW: usize = 400;
const HOP: usize = 160;
const FRAMES: usize = SAMPLES / HOP;
const BINS: usize = WINDOW / 2 + 1;
const BANDS: usize = 80;

type Model = Arc<TypedRunnableModel>;

pub struct Turn {
    model: Model,
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
    bands: Vec<[f32; BINS]>,
}

/// The mel scale as librosa has it: straight up to 1000 Hz, and then each step is a bit wider.
fn to_mel(hertz: f64) -> f64 {
    if hertz < 1_000.0 { hertz * 3.0 / 200.0 } else { 15.0 + (hertz / 1_000.0).ln() * 27.0 / 6.4_f64.ln() }
}

fn to_hertz(mel: f64) -> f64 {
    if mel < 15.0 { mel * 200.0 / 3.0 } else { 1_000.0 * ((mel - 15.0) * 6.4_f64.ln() / 27.0).exp() }
}

fn bands() -> Vec<[f32; BINS]> {
    let top = to_mel(RATE as f64 / 2.0);
    let edges: Vec<f64> = (0..BANDS + 2).map(|at| to_hertz(top * at as f64 / (BANDS + 1) as f64)).collect();
    edges
        .windows(3)
        .map(|edge| {
            let mut band = [0.0; BINS];
            for (bin, weight) in band.iter_mut().enumerate() {
                let hertz = bin as f64 * RATE as f64 / WINDOW as f64;
                let up = (hertz - edge[0]) / (edge[1] - edge[0]);
                let down = (edge[2] - hertz) / (edge[2] - edge[1]);
                *weight = (up.min(down).max(0.0) * 2.0 / (edge[2] - edge[0])) as f32;
            }
            band
        })
        .collect()
}

impl Turn {
    pub fn load(path: &str) -> TractResult<Self> {
        // The file leaves the number of recordings open. Here it's always one.
        let model = tract_onnx::onnx()
            .with_ignore_output_shapes(true)
            .with_ignore_value_info(true)
            .model_for_path(path)?
            .with_input_fact(0, f32::fact([1, BANDS, FRAMES]).into())?
            .into_optimized()?
            .into_runnable()?;
        let turn = std::f64::consts::TAU / WINDOW as f64;
        Ok(Self {
            model,
            fft: RealFftPlanner::new().plan_fft_forward(WINDOW),
            window: (0..WINDOW).map(|at| (0.5 - 0.5 * (turn * at as f64).cos()) as f32).collect(),
            bands: bands(),
        })
    }

    /// How loud it is in each of 80 bands, 100 times a second, the way Whisper wants it.
    fn picture(&self, sound: &[i16]) -> Vec<f32> {
        let last = &sound[sound.len().saturating_sub(SAMPLES)..];
        // Short ones begin with silence.
        let mut samples = vec![0.0_f32; SAMPLES];
        for (to, from) in samples[SAMPLES - last.len()..].iter_mut().zip(last) {
            *to = f32::from(*from) / 32_768.0;
        }
        let mean = samples.iter().map(|sample| f64::from(*sample)).sum::<f64>() / SAMPLES as f64;
        let spread = samples.iter().map(|sample| (f64::from(*sample) - mean).powi(2)).sum::<f64>() / SAMPLES as f64;
        let scale = 1.0 / (spread + 1e-7).sqrt();
        for sample in &mut samples {
            *sample = ((f64::from(*sample) - mean) * scale) as f32;
        }
        // Both ends are mirrored, so every window is full.
        let half = WINDOW as isize / 2;
        let end = SAMPLES as isize - 1;
        let at = |index: isize| {
            let inside = if index < 0 { -index } else if index > end { 2 * end - index } else { index };
            samples[inside as usize]
        };
        let mut picture = vec![0.0_f32; BANDS * FRAMES];
        let mut windowed = self.fft.make_input_vec();
        let mut waves = self.fft.make_output_vec();
        let mut power = [0.0_f32; BINS];
        for frame in 0..FRAMES {
            let start = (frame * HOP) as isize - half;
            for (offset, sample) in windowed.iter_mut().enumerate() {
                *sample = at(start + offset as isize) * self.window[offset];
            }
            self.fft.process(&mut windowed, &mut waves).expect("the sizes are fixed");
            for (power, wave) in power.iter_mut().zip(&waves) {
                *power = wave.norm_sqr();
            }
            for (band, weights) in self.bands.iter().enumerate() {
                let sum: f32 = weights.iter().zip(&power).map(|(a, b)| a * b).sum();
                picture[band * FRAMES + frame] = sum.max(1e-10).log10();
            }
        }
        let top = picture.iter().copied().fold(f32::MIN, f32::max) - 8.0;
        for value in &mut picture {
            *value = (value.max(top) + 4.0) / 4.0;
        }
        picture
    }

    /// From 0 to 1: how much it sounds as if they were done.
    pub fn is_over(&self, sound: &[i16]) -> TractResult<f32> {
        let input = Tensor::from_shape(&[1, BANDS, FRAMES], &self.picture(sound))?;
        let output = self.model.run(tvec!(input.into()))?;
        Ok(output[0].to_plain_array_view::<f32>()?.iter().copied().next().unwrap_or(0.0))
    }
}
