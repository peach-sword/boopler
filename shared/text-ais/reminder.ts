import type { AskOnce } from "./ask-once.ts";

// Small models know quite well when they need a tool. But they like to talk first, and then they say "I've put milk on your list" and
// haven't done it. One sentence right before the person's words changes that more often than anything in the instructions.
const forAll = "If they want something done or noted, use the tool for it before you say a word.";

// Only a small model gets the other two. With the first of them, the large Gemma said who had won the last race, although it can't know that.
// And with the second one, it no longer read web pages.
const forSmall = [
  forAll,
  // With all his tools in front of it, the small Gemma refused half of all everyday questions.
  "If they ask something that doesn't change, such as a recipe or a fact, you know it yourself, so just say it.",
  // "Ben, did you turn off the lights in the kitchen?" The small Gemma did so in 9 of 16 such cases. The quiet mark stands in the instructions,
  // because here, it also stayed quiet after "And about Basel?".
  "If they call somebody else by name, such as Ben or Mum, use no tool.",
].join(" ");

/** For every model at home, and for those that we don't know. */
export const withReminder =
  (askOnce: AskOnce, isSmall = false): AskOnce =>
  (request) =>
    askOnce({
      ...request,
      // It's in front of every question, so what the model has read before stays the same. The language stays the last sentence, see
      // `beforeWords`. And what he knows about today doesn't get it: with the reminder twice before the first question, the large Gemma switched
      // off the light for "Ben, did you turn off the lights in the kitchen?".
      messages: request.messages.map((one, at, all) =>
        one.role === "developer" && all[at + 1]?.role === "user"
          ? { ...one, text: `${isSmall ? forSmall : forAll} ${one.text}` }
          : one,
      ),
    });
