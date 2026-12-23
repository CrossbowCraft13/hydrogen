# Hydrogen

A Windows app that runs a YouTube channel. Hermes Agent plans each video, writes its title and description, and learns from the results. Claude Code animates and edits it in Blender and the ArtCraft apps. Hydrogen publishes it.

## Setup

Run `Hydrogen-Setup-1.0.0.exe`. The app asks its questions one at a time, once. Two things need you:

1. **Claude.** Hydrogen installs Claude Code with Anthropic's installer and opens Anthropic's sign-in page. A paid Claude plan is needed. Hermes uses the same sign-in. Hydrogen never sees the password or the token.
2. **A Google key.** Google requires every app that uploads to YouTube to have one. The app links to the three pages where you make it, for free, in about five minutes. Choose **External** and press **Publish app**, or Google signs you out every week.

On the last step Hydrogen downloads Blender, FilmCraft, EffectCraft, AniCraft, SoundCraft and PhotoCraft if they are missing.

## How it works

| Step | Who | What happens |
| --- | --- | --- |
| Plan | Hermes | Picks the next idea from the channel's results, its lessons and what works in the niche |
| Make | Claude | Writes scenes, renders, narrates, mixes and edits, and checks its own frames |
| Check | Hydrogen | Refuses a video that is black, frozen, silent, damaged or the wrong size or length |
| Describe | Hermes | Title, description, tags |
| Approve | You | Only in manual mode |
| Publish | Hydrogen | Uploads, and schedules at the best time |
| Critique | Hermes | One review of the animation, after publishing. Claude reads it before the next video |
| Learn | Hermes | Studies the numbers after 2 days, 1 week and 4 weeks |

Hydrogen keeps working from the tray when the window is closed.

## What YouTube does not allow

- An app cannot create a channel, rename it or change its profile picture. Hydrogen opens the right page, copies the name and shows the picture file.
- Revenue starts when YouTube accepts the channel into the Partner Program.
- YouTube does not pay for repetitive, mass-produced videos. Hydrogen refuses ideas that are close to earlier ones, but no app can promise income.

## Hardware acceleration

On by default, with a switch in Settings. Blender renders on the graphics card (OptiX, CUDA, HIP or oneAPI). Video is encoded with NVENC, AMF or Quick Sync. Each is tried on a real clip first, and the processor takes over when one fails.

## What it can reach

- Claude Code gets the video's own folder, Blender, ffmpeg and the ArtCraft apps. It has no shell and no web access. The ffmpeg tool refuses paths outside the folder.
- The scripts Claude writes for Blender are ordinary Python programs. Blender does not sandbox them, so they run with your user's rights.
- Hermes gets its memory and skills only, in its own folder, separate from any other Hermes on the computer.
- Google's tokens are encrypted with your Windows account.
- Everything is stored in `%APPDATA%\Hydrogen`.

## Development

```
npm ci
npm run ffmpeg      # Windows build of FFmpeg, checked against its checksum
npm test            # unit and integration tests
npm run build && npm run e2e
npm run exe         # release/Hydrogen-Setup-<version>.exe
```

Integration and end-to-end tests drive the real Claude Code, Hermes, Blender, FilmCraft and ffmpeg. Only the AI models' replies and Google's servers are stand-ins. `.github/workflows/windows.yml` does the same on a clean Windows machine, through the app's own installers and the built exe.

## Licences

FFmpeg is included as an LGPL build, unchanged. Its licence and source links are next to it in `resources\ffmpeg`. Claude Code, Hermes Agent, Blender and the ArtCraft apps are downloaded from their makers under their own terms. Hydrogen is not made or endorsed by Anthropic, Nous Research, Storytold, Google or YouTube.
