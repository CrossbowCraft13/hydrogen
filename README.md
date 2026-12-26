# Hydrogen

A Windows app that runs a YouTube channel. Hermes Agent plans each video, writes its title and description, and learns from the results. Claude Code animates and edits it in Blender and the ArtCraft apps. Hydrogen publishes it.

## Setup

Run the newest `Hydrogen-Setup-<version>.exe` from [Releases](https://github.com/CrossbowCraft13/hydrogen/releases/latest). The app asks its questions one at a time, once. Connecting your phone is one of them, and can be skipped. Two things need you:

1. **An AI.** Recommended is a paid Claude plan: Hydrogen installs Claude Code with Anthropic's installer and opens Anthropic's sign-in page, and Hermes uses the same sign-in. Hydrogen never sees the password or the token. Without a plan, choose a free AI or one of your own. See [Which AI](#which-ai).
2. **A Google key.** Google requires every app that uploads to YouTube to have one. The app links to the three pages where you make it, for free, in about five minutes. Choose **External** and press **Publish app**, or Google signs you out every week.

On the last step Hydrogen downloads Blender, yt-dlp, FilmCraft, EffectCraft, AniCraft, SoundCraft and PhotoCraft if they are missing.

## How it works

| Step | Who | What happens |
| --- | --- | --- |
| Plan | Hermes | Picks the next idea from the channel's results, its lessons, your nudges and what works in the niche |
| Hand out | Claude, the supervisor | Writes the script and the look, and gives every specialist one job |
| Make | Claudes, the specialists | All at the same time: a voice, model builders, an animator for each scene, a sound designer, a thumbnail artist |
| Direct | The supervisor | Looks at each scene as it comes in, and sends it back once if it is not good enough, while the others go on |
| Edit | The supervisor | Joins the scenes with the finished sound |
| Check | Hydrogen | Refuses a video that is black, frozen, silent, damaged or the wrong size or length |
| Revise | Claude | Once. It sees its video described by someone who did not make it, and improves the weakest parts. Changed scenes go back to their animators, all at once |
| Inspect | Hermes | Once. It can send the video back for one fix |
| Describe | Hermes | Title, description, tags |
| Approve | You | Only in manual mode, in the window or from your phone |
| Publish | Hydrogen | Uploads, and schedules at the best time |
| Rate | Hermes | Tells Claude what it did well and what not, after publishing, and again when YouTube has numbers |
| Learn | Hermes | Studies the numbers after 2 days, 1 week and 4 weeks |

**The wait between videos.** The next video is planned when the last one has been out for 2 days and Hermes has learned from its numbers. That makes about 3 videos a week at most. Only when you choose to post daily does the next one start right away.

**The team.** The specialists report to the supervisor, and the supervisor answers to Hermes. A piece starts as soon as what it needs is there: scenes wait for the models they show, and the mix waits for the voice. Each specialist can only write in its own folder. When one fails, the supervisor gives the job to someone new with better instructions, or does it itself. Hydrogen decides how many work at once from the computer's processor and memory, or you choose in Settings, up to 8. That is more than can render at once, because specialists mostly think and write. At most two whole scenes render at once, and small test pictures do not wait for them. To work without a team, turn off "Claude team" in Settings: a single Claude then makes everything, from the next video on. An AI on your own computer also works alone, unless you choose a number.

**Which program does what.** The supervisor chooses a program for every scene: Blender where depth, light or a moving camera matter, EffectCraft for words, numbers, charts and maps, AniCraft for drawn characters. EffectCraft also finishes the scenes that come from Blender. SoundCraft makes the music and the mix, PhotoCraft the thumbnail, and FilmCraft the narration and the edit. A plan that uses only Blender is questioned once.

**When something gets stuck.** Hydrogen looks after everyone at work, once a minute. A long render that goes on is left alone. What gets nowhere is stopped:

| What | Stopped after |
| --- | --- |
| A script in Blender that prints nothing and renders nothing | 10 minutes |
| A single frame, or an encode, without any progress | 30 minutes |
| A scene that cannot be finished within its time limit | About 10 minutes of rendering, when the pace is known |
| An ArtCraft app that does not come back | 10 minutes if it stands still, 45 if it still works |
| An AI that does not answer | 20 minutes, or 60 for one on your own computer |
| A piece of work that is never done | About 4 times what it usually takes, such as 40 minutes for a thumbnail |

Claude then hears what was too slow, and has to find out why and choose a simpler way before it goes on. If it gets stuck again, a new Claude starts with fresh eyes. After that the supervisor decides about the piece. When an AI does not answer twice in a row, the next one takes over. Nothing that is already made gets lost, waiting for a turn does not count, and neither does time that the computer slept. In the low gear of [power priority](#using-the-computer-meanwhile), programs get three times as long.

**Honest ratings.** Hermes has to name the fact behind every remark: something a frame shows, something Hydrogen measured, or a number from YouTube. Hydrogen throws away any remark without one.

**What stays.** Claude offers characters, sets and music from each video. Hermes keeps the ones that turned out well, and later videos use them instead of building them again. Hermes also writes down the channel's look and holds every video to it. Both are in the settings.

Hydrogen keeps working from the tray when the window is closed.

### One video without a channel

The + at the top also makes a single video that belongs to no channel. No YouTube account or Google key is needed for it, and nothing is uploaded.

1. **Questions.** What it is about, your own pictures, clips or sound and how to use them, the shape, the length, a narrator or none, and which programs may work on it. A program that is turned off is not connected for this video. Blender, EffectCraft or AniCraft has to stay on, because one of them makes the pictures.
2. **Making.** The same steps and the same team as for a channel, up to the title.
3. **Your review.** Watch it and press **Download**, or say what should change, as often as you like. That also works after the download, and from your phone with `change: ...`.

It has its own tab and works next to your channels. Hydrogen uses copies of your files. The video and those copies stay until you press **Delete this video**.

### Real footage

Claude can download real footage with [yt-dlp](https://github.com/yt-dlp/yt-dlp) and put pieces of it into a video. The setup asks how you want it, and you can change it at any time in Settings, under Channel. Each channel has its own answer, and so does each [single video](#one-video-without-a-channel).

| | Choices | At first |
| --- | --- | --- |
| **Which** | None, free to reuse, or anything | Free to reuse |
| **How much** | Little: 4 pieces of up to 8 seconds, 15% of the video. Some: 8 pieces of up to 15 seconds, a third of it. A lot: 40 pieces of up to a minute, 90% of it | Some |
| **How it is shown** | Worked in: cropped, colored to match, with words and animation on it. As it is: only cut to the right moment | Worked in |
| **Its sound** | On or off | Off |
| **Credit** | None. Short: name and link in one line of the description. Full: title, name, licence and link. On screen too: the name in the picture as well | Full |

- **Free to reuse** means the public domain, CC0 and CC BY, from Wikimedia Commons and YouTube. Hydrogen reads the licence itself before a download, and without a clear one it refuses. It also refuses music, games, sports, films and shows from YouTube, whatever their licence says. CC BY asks for a credit, so with no credit Claude only gets the public domain and CC0.
- **Anything** means every public website that yt-dlp can read, whatever the licence, and with no credit if you want none. Hydrogen checks no rights then. Only videos for adults and live streams stay out.
- **Links in a single video.** A video you link in the order is taken as it is, with its sound and whatever its licence. A link in a nudge for a channel follows the choices above.

> **What it can cost.** With **Anything**, the owner of a video can take the income of yours, have it removed, or give your channel a [copyright strike](https://support.google.com/youtube/answer/2814000). Three strikes can end a channel, and a credit does not prevent one. With **Free to reuse** that is unlikely but possible, because someone can put a free licence on a video that is not theirs. YouTube does not pay for videos that mostly [reuse the footage of others](https://support.google.com/youtube/answer/1311392), even with permission, and its terms do not allow downloading from it without permission. yt-dlp never uses your account.

yt-dlp has to be recent to work. While real footage is on, Hydrogen looks for a new version once a day and checks it against its published checksum.

## The window

- **Simple and Advanced.** Simple shows the current video, the last 28 days and your videos. Advanced adds a live web of every program Hydrogen talks to, with the supervisor handing out work to its specialists and Hermes reading the analytics, everyone on the team and what they are doing, a log of each call, the computer's load, and what Hermes has learned.
- **Steps.** From Idea to Upload, each with its percent. Beside the total are the time worked on the video so far, without pauses, and the time left. Rendered frames and uploaded bytes are counted. What cannot be counted is judged from the work so far and marked as estimated. The time left is worked out from how long each kind of work took in your earlier videos, so it gets better with every video.
- **Programs used.** The advanced view counts how often Blender and each ArtCraft app worked on the current video.
- **Channels.** The + beside the channel's name adds another one, or [a single video](#one-video-without-a-channel). Each has its own videos, Hermes memory and settings, and they work at the same time. A removed channel keeps its files, and comes back when it is connected again.
- **Nudge.** An idea or a style for the next video, the next 3, 10 or 25, or all of them. Name a channel, such as @somechannel, and Hydrogen looks at its newest preview pictures so that Hermes can follow its look and format. It never takes over characters, footage or titles. The video being made now does not change.
- **Style.** Paste up to six other channels, as links or @names, and every video from the next plan on is made to feel like them. A link to one of their videos works too. Hydrogen looks at their most watched recent videos, at the preview pictures and at moments from inside them, and at their titles and usual length. Hermes plans with that, Claude gets it for the pictures, and the channel's own look moves toward it. Under **What Hydrogen saw** you can read what it goes by. It never takes over characters, footage, titles or ideas, and it cannot hear them. A nudge still comes first.
- **Comments.** See [Comments](#comments).
- **Settings.** The page takes the whole window, with its groups at the side: Channel, Comments, AI, Messages, Power, Theme and App. Escape goes back.
- **Power.** See [Power control](#power-control).
- **Themes.** Nine of them, for light and dark: Hydrogen, Aurora, Ocean, Sunset, Ember, Orchid, Neon, Cosmos and Graphite. Each has its own background, gradient and surfaces. The background is live: the graphics card moves it, in small steps while a video is being made, and not at all while another window is in front. You can turn that off. Without hardware acceleration it is a picture.
- **Liquid glass.** Off at first. Panels let the background through and bend it at their edges, and a slider sets how see-through they are.
- **Posted.** Everything on the channel, with its numbers when you point at it. The score is Hydrogen's own: it compares a post with the others of its kind on the same channel. All other numbers come from YouTube. You can delete a video there too. That deletes it from YouTube for good, so only you can do it, never Hermes or an automatic step.

## Which AI

Claude Code makes the videos, and Hermes runs the channel. The AI behind each of them is your choice, in the setup and in Settings.

| | What | Good to know |
| --- | --- | --- |
| Recommended | Your Claude plan | The best videos |
| Free | OpenRouter's free models, Google Gemini | Need a free account. Daily limit, simpler videos |
| Free | DeepAI Gateway | Needs a free DeepAI account, made with Google or Apple. No daily limit, simpler videos. **Read the warning below** |
| Free | Ollama, LM Studio | Run on your computer without a limit. Need a strong graphics card |
| Your own key | Claude API, OpenAI, OpenRouter, DeepSeek, Z.ai, Kimi, Grok, Groq, Mistral, or any other address | You pay the maker for what you use |

- **Backups.** As many other AIs as you like, in the order you choose. The first one that can work takes over while your main AI is at its limit. If a backup does not answer, the next one goes on, and Hydrogen tries the silent one again after 15 minutes. This never counts against the video. Each service can be in the list once.
- **Back to Claude.** When your Claude plan has room again, Claude takes over within about a minute, even in the middle of a long step. What is finished stays. While a backup works, Hydrogen also asks every 5 minutes if the plan was refreshed early.
- **Models for single tasks.** One AI can use several of its models at the same time: one that directs, one for the scenes, one for Hermes, one for small tasks, and one that looks at the finished video. With DeepAI, OpenRouter, Gemini, OpenAI and the Claude API, Hydrogen looks for suitable ones by itself and tries each out first. You can choose them in Settings. With your Claude plan you can have Opus direct and Sonnet build the scenes.
- **At the limit of your Claude plan** nothing is begun until it refreshes. Before it starts something, Hydrogen asks Claude Code how full the plan is, so it also notices what you used yourself. It never goes on with extra usage, which costs money. A finished video still goes out.
- **Model.** Hydrogen tries the models out with one small question and picks one that can use tools and see pictures. You can pick another.
- **Effort.** How long the AI thinks, or automatic.
- Keys are encrypted with your Windows account. Claude Code and Hermes never get them: they talk to Hydrogen on your computer, and Hydrogen adds the key.

### DeepAI Gateway

[DeepAI Gateway](https://github.com/lavabyte/deepai-gateway) is a separate program by someone else. It lets other apps use the free models of DeepAI's coding app by presenting itself as that app.

> **Warning.** DeepAI's terms do not allow this without its written consent. DeepAI could block your account, and this can stop working at any time. Use an account you can do without.

Nothing of it is on your computer until you press **Get a key**. Then Hydrogen downloads one fixed version, checks it, starts it in the background and opens its page in your browser. Sign in there with Google or Apple, create a key on the page **API Keys**, and paste it into Hydrogen. Hydrogen starts it again whenever it is needed and ends it when you close Hydrogen. Other computers cannot reach it.

The program keeps your DeepAI sign-in in `%APPDATA%\Hydrogen\deepai`, not encrypted. **Disconnect** in Settings deletes it.

## Power control

The power button in the top bar. When it is lit, the computer goes to sleep once everything is done or every AI is at its limit, and wakes by itself for the next piece of work. It does not sleep while someone uses the computer, while another program keeps the screen on, as for a film, or when Windows could not wake it again. Many programs ask Windows to stay awake without a pause, such as audio tools and games. Music and downloads do too. For those it waits for 30 minutes without mouse or keyboard instead of 5. The dashboard says what it is waiting for. In Settings you can let it sleep without waiting for other programs. There is a one-minute countdown first.

In Settings you choose whether the backups keep the computer awake at your Claude limit, or whether it sleeps until the limit ends. While a video waits for your answer from the phone, the computer wakes every 45 minutes to look for it.

## Comments

Hydrogen looks at the new comments and replies on all videos of the channel every half hour, also on those it did not make, and hides the ones that do not belong there. The first look goes back 30 days.

- **What is hidden.** Spam, scams and people who pretend to be you, hate, threats and harassment. In Settings you can choose spam only, or plain insults too. Criticism stays, however harsh.
- **Nothing is lost.** Hidden means held for review, as in YouTube Studio, where you find them too. Settings lists each one, under Comments. **Show again** brings it back, and Hydrogen then leaves it alone. YouTube keeps hidden comments for up to 60 days.
- **Only you remove a comment for good.** Hydrogen never does that by itself. It also never answers viewers or blocks anyone.
- **How it decides.** Claude, or the AI you chose, reads the comments without any tools, and has to quote the words that are the problem. Hydrogen ignores a verdict whose quote is not in the comment. It can still be wrong now and then, so look at the list once in a while.
- It uses a little of your plan, and only when there is something new. At a usage limit and while Hydrogen is paused, new comments wait.

It is on for every channel, with a switch in Settings.

## On your phone

Hermes can write to you on Telegram, Discord or Slack through a bot of your own. The bot only listens to you. It knows you by a code from the setup.

You choose how much it writes on its own. **Only what needs me** is decisions and problems. **Normal** adds published videos, and when the computer is about to sleep, wakes or turns on. **Everything** adds the next idea, uploads, results, usage limits and updates. Each of these also has its own switch in Settings, and there is a daily summary at an hour you pick. You can change all of it from the phone too, such as "stop telling me when the computer sleeps".

Write back as you would to a person. Hermes knows what is being made and by whom, every video with its numbers and its rating, what it has learned, your settings, and how the computer is doing. Some examples:

- "How far is the video, and what is taking so long?"
- "Why did the last one do worse than the one before?"
- "Shorter titles from now on, and post daily."
- "Call it The glass squid and make the ending faster."
- "Send me the thumbnail." "Stop this one, I don't like the idea." "Start the next one now."

Under its answer, Hydrogen writes what was really done. Publishing, discarding or giving up a video, and switching to automatic, wait for your "yes". Deleting a published video, and everything about accounts and keys, only works in the window.

`status`, `pause`, `resume`, `approve`, `change: ...` and `discard` are carried out at once, without an AI, so they also work while your plan is at its limit. Conversations use a little of the same plan.

## Updates

Hydrogen looks for a new release every four hours, downloads it, and installs it when no video is being made and nobody is using the window. The switch is in Settings.

## What YouTube does not allow

- An app cannot create a channel, rename it or change its profile picture. Hydrogen opens the right page, copies the name and shows the picture file.
- Revenue starts when YouTube accepts the channel into the Partner Program.
- YouTube does not pay for repetitive, mass-produced videos. Hydrogen refuses ideas that are close to earlier ones, but no app can promise income.

## Hardware acceleration

On by default, with a switch in Settings. Blender renders on the graphics card (OptiX, CUDA, HIP or oneAPI). Video is encoded with NVENC, AMF or Quick Sync. Each is tried on a real clip first, and the processor takes over when one fails.

## Using the computer meanwhile

Blender, Claude Code, ffmpeg and the ArtCraft apps run with a lower priority in Windows, so your own programs go first. Hydrogen leaves you one or two processor threads, and keeps a quarter of the memory free: when less than that is left, the next Blender and the next specialist wait until another is done. A graphics card shares itself out less strictly, so a game and a render on the same card can still slow each other down. Power priority helps with that, and pausing Hydrogen ends it.

**Power priority**, in Settings and on at first, goes by what you are doing:

| | When | What Hydrogen takes |
| --- | --- | --- |
| Low | Its window is minimized or closed to the tray, or another app is fullscreen over it | A quarter of the processor threads, at the lowest priority. One Blender at a time, which rests between frames so that the graphics card is free two thirds of the time |
| Normal | The window is open, also when you click into another app | All but one or two threads |
| Full | The computer is locked, or nobody has used it for 5 minutes | Every thread, at normal priority |

It changes within two seconds, for work that is already running too. A film, or a game played with a controller, counts as you being there. Work takes longer in low, and its time limits stretch with it. The quarter of the memory stays free in all three, because a render cannot give memory back when you return.

## What it can reach

- Claude Code gets the video's own folder, Blender, ffmpeg and the ArtCraft apps. It has no shell and no web access, except that it can search for footage and download it, see [Real footage](#real-footage). The ffmpeg tool refuses paths outside the folder.
- The scripts Claude writes for Blender are ordinary Python programs. Blender does not sandbox them, so they run with your user's rights.
- Hermes gets its memory and skills only, in its own folder, separate from any other Hermes on the computer. Messages arrive in a second folder without any AI. Hydrogen passes on only what you wrote yourself. In a conversation Hermes can only name what should be done, from a fixed list, and Hydrogen checks it and does it.
- The AI that reads viewers' comments has no tools and no memory. It can only name comments to hide. Hydrogen keeps the words of hidden comments for 60 days, and of the others only that they were read.
- Google's tokens, AI keys and the bot's token are encrypted with your Windows account.
- Everything is stored in `%APPDATA%\Hydrogen`.

## Development

```
npm ci
npm run ffmpeg      # Windows build of FFmpeg, checked against its checksum
npm test            # unit and integration tests
npm run build && npm run e2e
npm run exe         # release/Hydrogen-Setup-<version>.exe, with its .blockmap and latest.yml
```

Integration and end-to-end tests drive the real Claude Code, Hermes, Blender, FilmCraft and ffmpeg. Only the AI models' replies, Google's servers and Telegram are stand-ins. `.github/workflows/windows.yml` does the same on a clean Windows machine, through the app's own installers and the built exe, and has the installed app update itself.

### Publishing a version

1. Raise `version` in `package.json` and add `notes/<version>.md`.
2. Merge to `main` and wait for the Windows workflow to pass.
3. Run the **Publish release** workflow from the Actions page. It publishes the tested installer with the two files that installed copies need to update themselves.

## Licences

FFmpeg is included as an LGPL build, unchanged. Its licence and source links are next to it in `resources\ffmpeg`. Claude Code, Hermes Agent, Blender, yt-dlp and the ArtCraft apps are downloaded from their makers under their own terms. Hydrogen is not made or endorsed by Anthropic, Nous Research, Storytold, Google or YouTube.
