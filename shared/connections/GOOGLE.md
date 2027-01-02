# Google Calendar and Gmail: our own app at Google

Somebody clicks "Google Calendar", reads one sentence, and says yes on Google's page. That's all they do.
For that, we need an app of our own at Google.

Read on Google's own pages on 28 December 2026. So far, all of it has only worked with a made-up Google.

| What                                                       | Where we stand                          |
| ---------------------------------------------------------- | --------------------------------------- |
| The sign-in, the sentence, and Google's button             | Built                                   |
| [An app for one person](#a-for-one-person), to try it      | Any maintainer can make one in a minute |
| [The app for everybody](#b-for-everybody)                  | Needs boopler.ai online                 |
| [Google's own server for AIs](#googles-own-server-for-ais) | Built, for the calendar and Gmail       |
| [Google's review](#what-google-wants-for-the-review)       | Comes after the app for everybody       |

On a Mac, nobody has to sign in for the calendar. The Mac already knows it: [see here](README.md).

## Make the app

### A. For one person

Google calls it
[personal mode](https://support.google.com/cloud/answer/15544987#personal-mode-onboarding). There's no review,
no warning, and nobody has to sign in again after 7 days. But only the Google account that made it can use it,
and it can never become the app for everybody.

1. Open
   [Google's page for it](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true),
   with the account whose calendar you want to try.
2. "Select Project", "Create a new project". Call it "Boopler test".
3. "Name": "Boopler". "Desktop app" and "Use this client for an AI-powered agent" are chosen already.
4. Agree to the terms, click "Continue", then "Download JSON".
5. [Take the file](#take-the-file).

### B. For everybody

First, boopler.ai needs two pages: what the Boopler does, and the privacy text. Without their addresses, the
button "Publish app" stays gray. Google says that they're
["required for all external production apps"](https://support.google.com/cloud/answer/15549049), and
[somebody reports](https://discuss.google.dev/t/publish-app-disabled-for-a-personal-use-desktop-oauth-app-which-branding-fields-are-missing/406396)
that the button worked as soon as they had added them.

1. [A new project](https://console.cloud.google.com/projectcreate) called "Boopler".
2. [Switch on the calendar and Gmail](https://console.cloud.google.com/flows/enableapi?apiid=calendar-json.googleapis.com,calendarmcp.googleapis.com,gmail.googleapis.com,gmailmcp.googleapis.com):
   choose "Boopler", "Next", "Enable".
3. [Overview](https://console.cloud.google.com/auth/overview), "Get started". App name "Boopler", audience
   "External". People see the "User support email" on Google's page.
4. [Branding](https://console.cloud.google.com/auth/branding): the home page, the privacy text, and
   `boopler.ai` as the authorized domain. Leave out the logo, because a logo needs the review.
5. [Audience](https://console.cloud.google.com/auth/audience): "Publish app". Before that, the privacy text and the
   software have to [say the same about deleting](#in-this-order).
6. [A new client](https://console.cloud.google.com/auth/clients/create): "Desktop app", called "Boopler", with
   a tick at "Use this client for an AI-powered agent". Then "Download JSON".
7. [Take the file](#take-the-file).

**Before the two pages are online,** leave out steps 4 and 5. Add people under "Audience", "Test users"
instead. It works at once, but everybody has to sign in again
[every 7 days](https://support.google.com/cloud/answer/15549945).

**Before the review,** Google shows a warning first. People click "Advanced", then
["Go to Boopler (unsafe)"](https://developers.google.com/people/v1/troubleshoot-authentication-authorization).
Only [100 new people](https://support.google.com/cloud/answer/7454865) can sign in until then, and nobody can
reset that number. After the review it no longer counts, so one project is enough.

### Take the file

```sh
mise exec -- bun run google-app
```

It takes the newest file from the Downloads, asks Google whether it knows this app, puts it into the keyring of
this computer, and deletes the file. It never prints what's in it. Then start the software again.

**The app never belongs in the repository.** [Google's terms](https://developers.google.com/terms) forbid that
for open source. A finished package has it inside: put the content of Google's file into
`BOOPLER_GOOGLE_APP` when you build it. Whoever builds the software from the code makes an app of their own.

## Google's own server for AIs

From 1 February 2027, an AI from outside
[has to use Google's own MCP servers](https://developers.google.com/workspace/guides/quota-usage-tiers). It's in
[Google's terms](https://workspace.google.com/terms/ai-tools/), too. So our tools talk to those, in
[`google/google.ts`](google/google.ts).

**Our own tools stay on top.** Google's server describes its 9 tools for the calendar in 28,000 characters, and
an AI would have to read them each time. Ours are 5 tools with 4,400 characters.

**It can do less than Google's normal interface.** There's no way around that, because Google's command-line tool
has the same functions. So in Google Calendar, he can't:

- change or end an appointment that repeats "from now on". He can only do it for this one, or for all of them,
  also the past ones. He says so and asks which they mean.
- change how often something repeats, or move it to another day of the week. He can add a new one and delete the
  old one.
- move an appointment to another calendar.
- know which calendars somebody has hidden. He looks into all of them.

**It asks people for a yes.** With a private account, reading never needs one. In an office, Google asks
[by default](https://developers.google.com/workspace/guides/mcp-elicitation#administrator_user_review_policies) before
he reads what somebody from outside has sent or shared, and that's nearly every email. An administrator can also want a
yes for everything else, or a new one each time.

So he says what a yes would allow: "Google wants to know whether I may search all of your emails from now on. May I?"
Google keeps that for 90 days. People can also say "only this once".

**A yes only goes to what Google had asked about before the answer.** For each request, he keeps Google's `requestState`
and sends it back with the yes, as
[Google wants it](https://developers.google.com/workspace/guides/mcp-elicitation#headless-with-human-review). If
something new is hidden by then, he asks again. And if nothing has the words that somebody looks for, looking at
everything on that day is a question of its own. A yes to a change never lets him read more than that one appointment.

**Google asks about each calendar.** "From now on" is for all of them, so he asks once. But an administrator can take that
away, because they want a new yes for each thing. Then he asks about one calendar after the other, and first about the
list of them. He keeps what they've already allowed until he has answered them. A no ends all of it. What somebody
allows in one conversation counts in no other one, also if two Booplers are asked the same.

[Deleting always does](https://developers.google.com/workspace/guides/mcp-elicitation), and so does whatever
other people see, such as an entry in a shared family calendar. He asks "Shall I?" then, as
[everywhere else](README.md#when-he-asks-shall-i). Google recommends that its question is answered "through a
path that the model can't alter or automate". Ours is a little less than that. The program makes sure that the
person has said something new after the question, but the AI decides whether it means yes.

**The headers have to repeat the body.** Google refuses a request with "Header mismatch" if `Mcp-Method` and
`Mcp-Name` are missing. Its guide doesn't say that.

**It has a limit for all of our customers together:** 5,000 requests a day, for each service. Searching Gmail
counts as 10. As soon as we need more, [we pay for every request](https://developers.google.com/workspace/guides/quota-pricing),
from the first one on:

| What              | Free each day | Price after that |
| ----------------- | ------------- | ---------------- |
| Calendar requests | 5,000         | $0.25 per 1,000  |
| Gmail searches    | 500           | $5 per 1,000     |

One question about the calendar takes one request for each calendar, and three if nothing has the words that he
looks for. So with four calendars, the free ones are enough for about 1,000 questions a day. He asks nothing
before somebody talks about the calendar.

## Until everybody can use it

| What                           | How long Google takes                                                                      | What it costs                    |
| ------------------------------ | ------------------------------------------------------------------------------------------ | -------------------------------- |
| Name and logo on Google's page | Minutes, sometimes [2 to 3 working days](https://support.google.com/cloud/answer/13463817) | Nothing                          |
| Calendar                       | About 10 working days                                                                      | Nothing                          |
| Sending mail                   | About 10 working days                                                                      | Nothing                          |
| Reading Gmail                  | About 6 weeks                                                                              | A security check, **every year** |

A lab does the security check. [Four labs](https://gladistechnologies.com/guides/google-casa-security-assessment/)
name their prices: about $500 to $3,000 for the small level, and about $3,000 to $9,000 for the big one. Google
picks the level. It doesn't say whether an app needs the check that has no server of its own, so we have to count
on it.

**So we start with the calendar, and Gmail comes later.**

## On a server or another device

Google sends people back to the device where they clicked, to `http://127.0.0.1:9000/connected`. That's right as
long as the software runs on the same computer. If it runs somewhere else, people can sign in once on that
computer. Or they copy the address from the address bar, and the page hands it to `connections.finish(address)`.
The page has no field for that yet.

Later, a small page on boopler.ai can pass it on. That takes a second client in the same project, of the type
"Web application". The iPhone app needs one of its own, too, of the type "iOS". One review covers all of them.

## What Google wants for the review

The [requirements](https://support.google.com/cloud/answer/13464321), and where we stand:

| What                                                                                               | Where we stand                        |
| -------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Proof that boopler.ai is ours, in [Search Console](https://search.google.com/search-console)       | Possible now, with a DNS entry        |
| A public home page that says what the Boopler does and links to the privacy text                   | Built, not online                     |
| A privacy text on the same domain that says what happens with Google's data                        | Draft below                           |
| A sentence in the software, right before the yes. The privacy text alone isn't enough              | Built, see `before` in the page texts |
| Help on how people disconnect and delete their data                                                | Draft below                           |
| A reason for each permission, and why a smaller one isn't enough                                   | Finished below                        |
| A video in English that shows the sign-in and every permission in use                              | Script below                          |
| A button that follows [Google's rules](https://developers.google.com/identity/branding-guidelines) | Built, but Google wants its own font  |

### The permissions

Two are enough for the calendar. Paste this into Google's form:

> **calendar.events:** Boopler is a voice assistant button for the home. The user presses it and speaks.
> The Boopler software runs on the user's own computer. It looks up, creates, changes, and deletes events
> when the user asks for it, for example "What do I have tomorrow?" or "Move the dentist to Thursday at
> nine." With calendar.events.readonly, users could not add or move events. With calendar.events.owned, the
> calendars that others share with the user would be missing, such as a family calendar.
>
> **calendar.calendarlist.readonly:** Boopler needs the names of the user's calendars, so that "Add it to
> Family" goes to the right one. There is no narrower permission for this. Boopler does not ask for access
> to settings, sharing, or whole calendars.

For Gmail, `gmail.send` goes into the same review. With it, he can send mail and read none. Everything that
reads mail takes about 6 weeks and a
[security check every year](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
by a company that we pay.

Gmail also needs `openid`. It only gives him a number, so he notices when somebody connects another account
([why](README.md#when-a-service-ends-the-sign-in)). It isn't a sensitive permission, so it needs no review of its own.
But [Google shows people one more page for it](https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions),
before the one with the permissions. That's why the calendar goes without: there, he finds out from the calendars
themselves.

So the mark of a calendar comes from the address of its owner. An office can
[give the address of somebody who has left to somebody new](https://knowledge.workspace.google.com/admin/users/delete-or-remove-a-user-from-your-organization#reuse-or-restore-the-email-address),
and then both have the same mark. That only matters if the new one also gets the same computer, with the same user and
the same Boopler, within the two weeks for which he keeps what came from Google. Whoever has all that can open
everything else that he remembers, too. The mark is no lock.

### The part of the privacy text

A lawyer should read it. It's only true as long as the software works as it does now. The last point has
[a second version](#with-googles-yes-to-the-two-weeks), and only one of the two may go online.

> **Google Calendar**
>
> You can connect your Google Calendar. The Boopler software on your computer then looks up, adds, changes,
> and deletes appointments when you ask for it.
>
> - **Where your data goes:** from Google to your computer, and from there to the AI that you've chosen, so
>   it can answer you. Peach Sword never receives it.
> - **What the AI does with it:** with a key from OpenAI, OpenAI doesn't train its models with it. It keeps
>   requests for up to 30 days to detect abuse.
> - **What stays on your computer:** the key to your calendar, in your computer's keyring. And what you've
>   talked about, in your Boopler's memory and under "Said. Done.", until you delete it or disconnect the
>   calendar.
> - **What we don't do:** no advertising, no selling, and no training of AI models with your Google data.
> - **How to end it:** disconnect your calendar on the page "Connections". Your Boopler then deletes
>   everything you've talked about since it first used your calendar. The software tells you so before you
>   click.
> - **If you remove Boopler in your Google Account,** under "Third-party connections": as long as your
>   computer is on, your Boopler notices that within about a day. If you're talking to it right then, it tells
>   you and ends the conversation. After that, it doesn't use any of this any more, and it deletes it within
>   an hour.
>
> Boopler's use of information received from Google APIs will adhere to the
> [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
> including the Limited Use requirements.

> **Google Kalender**
>
> Du kannst deinen Google Kalender verbinden. Die Boopler-Software auf deinem Computer schaut dann nach,
> trägt Termine ein, ändert und löscht sie, wenn du darum bittest.
>
> - **Wohin deine Daten gehen:** von Google auf deinen Computer und von dort an die KI, die du gewählt hast,
>   damit sie dir antworten kann. Peach Sword bekommt sie nie.
> - **Was die KI damit macht:** Mit einem Schlüssel von OpenAI trainiert OpenAI seine Modelle nicht damit.
>   Anfragen bleiben dort bis zu 30 Tage gespeichert, um Missbrauch zu erkennen.
> - **Was auf deinem Computer bleibt:** der Schlüssel zu deinem Kalender, im Schlüsselbund deines Computers.
>   Und worüber ihr geredet habt, im Gedächtnis deines Booplers und unter "Gesagt, getan.", bis du es löschst
>   oder den Kalender trennst.
> - **Was wir nicht tun:** keine Werbung, kein Verkauf und kein Training von KI-Modellen mit deinen
>   Google-Daten.
> - **Wie du es beendest:** Trenne deinen Kalender auf der Seite "Verbindungen". Dein Boopler löscht dann
>   alles, worüber ihr geredet habt, seit er deinen Kalender zum ersten Mal benutzt hat. Die Software sagt dir
>   das, bevor du klickst.
> - **Wenn du Boopler in deinem Google-Konto entfernst,** unter "Verbindungen zu Drittanbietern": Solange dein
>   Computer läuft, merkt dein Boopler das innerhalb von etwa einem Tag. Wenn du gerade mit ihm redest, sagt
>   er es dir und beendet das Gespräch. Danach benutzt er nichts davon mehr, und er löscht es innerhalb einer
>   Stunde.
>
> Boopler hält sich bei Daten, die es von Google bekommt, an die
> [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
> einschliesslich der Regeln zur eingeschränkten Nutzung.

### With Google's yes to the two weeks

People could lose his memory for good, only because they have a new password. So we'd like to wait two weeks, and
[ask Google](#what-google-could-object-to) whether that's fine. **Without a yes in writing, everything above stays as it
is, and `forgetsAfterMs` in `boopler/program/from-google.ts` is 0.** With it, that's 14 days, and the last sentence
of the last point becomes this:

> After that, it doesn't use any of this any more. It only lies on your computer for two more weeks, in case you
> connect your calendar again. Then your Boopler deletes it.

> Danach benutzt er nichts davon mehr. Es liegt nur noch zwei Wochen lang auf deinem Computer, falls du deinen
> Kalender wieder verbindest. Dann löscht er es.

### The help on deleting

> **Disconnect Google Calendar:** open the Boopler's page, click "Connections", then "Google Calendar" and
> "Disconnect". The Boopler gives its key back to Google and deletes it. It also deletes everything you've
> talked about since it first used your calendar. To delete that without disconnecting, open "Said. Done."
> and click "Forget all of it".

### The video

About two minutes, with English menus, and unlisted on YouTube. Use a new Google account with made-up
appointments.

1. boopler.ai, with name and logo.
2. The Boopler's page: "Connections", a click on "Connect" at "Google Calendar", the sentence, and "Continue with Google".
3. Google's sign-in. Stay on the page with the permissions for five seconds. The name "Boopler" and both
   permissions have to be readable. Click into the address bar, so the `client_id` can be seen.
4. Tick both permissions and say yes. The Boopler's page shows the calendar as connected.
5. Google Calendar next to it. Press the Boopler and ask: "What do I have tomorrow?"
6. "Add lunch with Bo on Friday at noon to Family." It appears in the calendar "Family".
7. "Move it to one o'clock." Then: "Cancel lunch with Bo."
8. Stay on the sentence about forgetting for a moment, then "Disconnect". "Said. Done." is empty, and in the
   Google Account, Boopler is gone from "Third-party connections".

## What Google could object to

- **Training.** [Google's rules](https://developers.google.com/workspace/workspace-api-user-data-developer-policy)
  forbid to train AI models with its data.
  [OpenAI doesn't do that with a key](https://developers.openai.com/api/docs/guides/your-data). With a
  personal ChatGPT plan,
  [it may](https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance),
  unless people switch that off. So before the software offers Google Calendar with a plan, it has to say
  so. Every other AI has to be checked, too.
- **A yes for every step.** Google wants people to confirm what an AI does, and names "a verbal command" as
  one way. With the Boopler, somebody asks out loud each time. That's our answer.
- **Hidden instructions.** An invitation can contain text that tries to give the AI orders. Google wants a
  protection against that. Today we tell the AI that such text is data and never an instruction. In 40 tries
  with emails like that, OpenAI's small text model followed none. Google names its own filter, Model Armor,
  or "other prompt injection protection". They may ask for more.
- **Another permission for Gmail?** Google's servers also take `gmail.messages.readonly`, which isn't in any of its
  lists. If it counts as less critical than `gmail.readonly`, Gmail wouldn't need the security check. Ask Google.
- **Data after disconnecting.** Google's [terms](https://workspace.google.com/terms/ai-tools/) forbid to keep any,
  from 1 February. So as soon as somebody disconnects Google Calendar or Gmail, he deletes everything since he first
  used it. The same counts when somebody takes the access away in their Google Account. Google doesn't tell us that,
  so [he asks once a day](README.md#when-a-service-ends-the-sign-in). If he notices it in the middle of a conversation,
  nothing from there goes to an AI from that moment on, not even to explain it. He says one fixed sentence, and then the
  conversation is over. Until then, only the voice still knows what it got before. After that, all of it gets deleted.
  That also happens if somebody connects the same account again before.
- **Waiting two weeks with that needs a yes from Google.** The rule has no time in it. We'd like to wait, because Google
  only says that a sign-in is over, and not why. It can also be a new password with Gmail, a computer that was off for
  half a year, or the 7 days before the app is published. People would lose his memory for good then. This is the
  question:

  > Boopler runs on the user's own computer. When a refresh token stops working, the app can't tell whether the user
  > has revoked access or, for example, changed the password. From that moment, the app sends no Google user data to
  > the AI provider any more, and no new conversation uses any. A conversation that is already running still has what
  > it got before. It ends as soon as the assistant has said why, within one minute. What the app had stored stays on
  > the user's own computer for up to 14 days, so that the user can sign in again without losing it, and is then
  > deleted. When the user disconnects in the app itself, it's deleted at once. Is this in line with section 2(d) of
  > the Workspace AI Tools Addendum?

- **Copies.** While the calendar is connected, what the Boopler says about appointments stays in its memory. People
  can delete it at any time, and the privacy text says so.

## In this order

1. Try it with an app for one person (A). **Also try what the texts promise,** with the software that people will get.
   Nothing below happens before all of this works:
   - Ask him for an appointment. Then take the access away in the Google Account, and restart the software.
   - Once the page says that Google Calendar doesn't let him in any more, ask him about this appointment again, in a new
     conversation. He must not know it any more.
   - With `forgetsAfterMs` at 0, no file in his folder has a word of it an hour later.
   - Once more, but **in a conversation that's still open:** ask him about another appointment right after you've taken
     the access away. He says that Google doesn't let him in any more, and then the conversation is over.
   - And once more, but **connect the same account again right away.** With 0, he still must not know the first
     appointment.
   - **What he says doesn't show what his AI still got.** Also run the offline revocation check (`bun run connections-check`)
     on the commit of that software. With a made-up Google, it takes the access away in the middle of an answer, and
     while a request still waits to go out. Then it reads every request to the AI. None may have a word from the calendar
     in it.
2. Ask Google [the question about the two weeks](#what-google-could-object-to), once this has worked. It says that
   nothing gets used any more, so that has to be true.
3. Put boopler.ai online, with the privacy text and the help. **Without Google's yes in writing, `forgetsAfterMs` is 0, and
   the text is the one above.** The text and the software always have to say the same.
4. Make the app for everybody (B). From then on, the first 100 people can use it.
5. Prove that boopler.ai is ours, and get name and logo approved.
6. Record the video and hand in both permissions.
7. Answer Google's emails quickly. The review waits for us each time.
