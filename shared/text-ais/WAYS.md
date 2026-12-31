# How each plan gets into the Boopler

Which ways lead to each AI, whether its maker allows them, how many clicks they take, and what's missing. Read at the providers on 29 December 2026. Who the Boopler is for them: free, open-source software that runs on the customer's own computer, and belongs to a device that we sell.

## In short

| Plan                  | Best allowed way                                         | Allowed?                                                                                   | Clicks                                   | To copy           | First word                                                                                            |
| --------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------- |
| **ChatGPT Plus**      | "Continue with ChatGPT"                                  | **Yes** for open-source software. **Two open questions:** the family, and that we sell him | 3 to 4                                   | Nothing           | 0.5 s, measured with a key and the same code                                                          |
| **ChatGPT Pro**       | The same, or its API credit with OpenAI's own live voice | The same. With a key, private use is fine                                                  | 3 to 4, or about 10                      | Nothing, or 1 key | 0.5 s, or the live voice                                                                              |
| **Claude Max, Ultra** | An API key, paid by the plan's monthly credit            | **Unclear:** "not for consumer use"                                                        | About 12, later maybe 7                  | 1 key             | Not tried yet                                                                                         |
| **Claude Pro**        | None                                                     | **No**                                                                                     | –                                        | –                 | –                                                                                                     |
| **Mistral Pro, Max**  | An API key, paid by the plan's allowance                 | **Unclear:** the API is "limited to business customers"                                    | About 8                                  | 1 key             | About 0.8 s, [measured by others](https://artificialanalysis.ai/models/mistral-small-4-non-reasoning) |
| **Grok, every plan**  | None yet                                                 | **No,** only for "select partners"                                                         | –                                        | –                 | –                                                                                                     |
| **Local AI**          | What already runs on the computer, or ours               | **Yes**                                                                                    | 1, and a download if there's nothing yet | Nothing           | See [below](#local-ai)                                                                                |
| **Any other AI**      | A sign-in with OpenRouter, or an API key                 | OpenRouter: **yes.** With a key, it depends on whose it is                                 | OpenRouter 3, a key about 8              | Nothing, or 1 key | Depends on the AI                                                                                     |

All of them can use his tools.

## ChatGPT Plus and Pro

**The way:** OpenAI's "Sign in with ChatGPT". For open-source software that runs on the user's computer, nobody has to register anything
([overview](https://developers.openai.com/siwc/token-sharing-open-source)). People click "Continue with ChatGPT", pick their account in the browser and
allow it. He then uses OpenAI's normal Responses API with a token that lasts an hour.

**Allowed:** yes.

- "At launch, ChatGPT plan usage is available to open-source projects, personal projects that run locally, and selected private apps."
  ([OpenAI's guide](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt))
- "Requests must originate from the user's local runtime", "Any persistent storage of Authentication Tokens must be local and under the user's control",
  and "Users must be able to use their ChatGPT plan through SIWC without paying you" ([terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) of
  4 November 2026, number 1 and 3.1).

**Open, and only OpenAI can answer it:**

1. **The family.** "Requests must be for the authenticated user and arise from their activity". "Another user's activity must not trigger requests to the
   authenticated user's account." (3.1). Taken literally, only the person whose plan it is may talk to him. The same number forbids "Using one user's
   subscription to fulfill another user's requests".
2. **The device.** The software is free, but people pay us for the Boopler. Somebody else who sells hardware asked OpenAI the same on
   [28 December 2026](https://community.openai.com/t/sign-in-with-chatgpt-are-free-closed-source-local-apps-eligible/1423994), without an answer so far.
   It speaks for us that anybody can use the software without buying anything, as soon as its code is public.

**What it can do:** text and tools, no sound ([limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)). Web search is possible
if the account allows it.

**How good:** OpenAI's small model, GPT-6 Luna, did 522 of 522 test conversations right on 29 December 2026, with the calendar, lamps, a clear "No" and German.
That was with an API key; live verification with a ChatGPT subscription sign-in is still pending.

**How much:** with that model, Plus covers 350 to 3,000 messages in five hours ([limits](https://learn.chatgpt.com/docs/pricing#included-usage)). He needs a few for each conversation. All apps share that, and people can give each app a
share of their week. Pro has no limit for five hours.

**Free and Go:** the documentation speaks of Plus and Pro, but the help center says "Supported open-source tools remain available to all ChatGPT users"
([help](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)). So those may work, too. Nobody has tried it.

**What we may not take:** OpenAI's own [development kit](https://github.com/openai/sign-in-with-chatgpt-devkit). Its license is "noncommercial" and excludes
products of a company, "whether or not a fee is currently charged". Ours is written from the documentation alone.

**What the page has to show** ([guidelines](https://developers.openai.com/siwc/ui-ux-guidelines)): a button "Continue with ChatGPT", once after the first sign-in
"You're using your ChatGPT plan", and always a link "Manage usage". The terms also want a privacy notice before the sign-in.

## Claude

**Max and Ultra:** both plans bring $100 or $200 a month for the API ([credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)), "to
build and run your own applications and agents". People link that once in their settings at claude.ai, and then make a key.

**Allowed: unclear.** The [commercial terms](https://www.anthropic.com/legal/commercial-terms) apply to every key: "Services under these Terms are not for consumer
use." On the other side, Anthropic gives private people this credit for exactly that; clarification from Anthropic is pending.

**Fewer clicks, without a key:** Anthropic has a small program, `ant`, whose [sign-in](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/authentication)
in the browser "lets you call the API without creating or managing an API key". Ours could start it. But it's "intended for local development and
scripting on your own machine", so that question belongs into the same letter.

**Pro: no.** It has no credit. "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests
through Free, Pro, Max, or Ultra plan credentials on behalf of their users." ([rules](https://code.claude.com/docs/en/legal-and-compliance)). The same page lets
products run an unchanged Claude Code in which people sign in themselves. For something that isn't Claude Code itself, it says "Unless previously approved,
Anthropic does not allow" ([Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)). So that needs a yes, too.

**Two other new ways don't help:** with "Sign in with Claude", ["Apps can't use your plan"](https://support.claude.com/en/articles/19079089-use-your-claude-account-to-sign-in-to-other-apps).
["Linked billing"](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app) needs a server of ours that gets all
the words, and the plan's credit can't pay for it.

## Mistral

**Pro and Max:** "The API allowance covers API usage, such as calls from your own applications and third-party tools. Pro, Max, and Team plans include both."
([keys](https://docs.mistral.ai/vibe/code/cli/api-keys-profiles)). People make a key in Mistral's console.

**Allowed: unclear.** The terms for private people, [in the EU](https://legal.mistral.ai/terms/eu-consumers-terms-of-service) and
[everywhere else](https://legal.mistral.ai/terms/row-consumer-terms), leave out "access to any of our APIs, which are limited to business customers". So Switzerland
is no exception; clarification from Mistral is pending.

**The model:** Mistral Small 4. The new Mistral 5 Nano is a "Public Preview", and Mistral
[may train](https://legal.mistral.ai/terms/commercial-terms-of-service) with everything that goes to one of those, whatever people have switched off.

**No sign-in for others.** Mistral's own program signs people in through the browser. We found nothing that lets other programs do the same.

## Grok

"OAuth applications are currently available to select partners." ([xAI](https://docs.grok.com/build/agents-window/security/oauth-applications)). It has let in a
few open-source programs; partner approval has been requested.

## Any other AI

- **OpenRouter** sells many AIs behind one account, and lets every program sign people in: "Use OAuth to let your users bring their own OpenRouter API key to
  your app." ([guide](https://openrouter.ai/docs/guides/overview/auth/oauth)). Three clicks, nothing to copy. People pay there by use, and have to be 18.
  By default, it also hands questions on to companies that keep them and train with them. We
  [keep those out](https://openrouter.ai/docs/guides/routing/provider-selection) with every request (`noTraining` in
  [`openrouter.ts`](openrouter.ts)), because Google demands that for its data. So a model doesn't answer there if only such companies have it.
- **A key:** almost every AI understands OpenAI's older format. Somebody needs the address, the name of the model and the key.

## Local AI

Everything stays at home, and nobody has to allow it. Two things count: whether something runs already, and whether the computer is good enough.

- **Something runs already:** he finds Ollama and LM Studio by himself, with the models that they have, and which of those can use tools. Ollama also has models
  that run in its cloud. He never uses those, because then the words would leave the home.
- **Nothing is there yet:** he brings Gemma 4 by Google (Apache 2.0) and `llama-server` from llama.cpp (MIT, 18 to 33 MB), which runs on almost every computer.
  With 32 GB of memory, it's the large one, and that one did all of our test right. With 16 GB, it's the small one, which makes more mistakes. With less, there's
  none. [README.md](README.md#which-model) has all numbers.
- **A Mac with macOS 27 has a small AI of its own,** and a program may use it through Apple's Foundation Models. We tried it, and it did 12 of 38 things right.
  So he doesn't offer it. It's worth another look with Apple's next one.
