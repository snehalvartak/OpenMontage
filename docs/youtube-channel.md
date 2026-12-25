# Connect your YouTube channel

Signs OpenMontage in to one YouTube channel that you own, with read-only access. It can't upload, edit or delete videos.

## Settings

Copy these from `.env.example` to `.env`:

| Setting | Meaning |
|---|---|
| `YOUTUBE_CHANNEL_HANDLE` | Your channel, such as `@YourChannel`. A sign-in to any other channel is refused. |

## Set up

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project using the Google account that owns the channel.
2. Turn on **YouTube Data API v3**, **YouTube Analytics API** and **YouTube Reporting API**.
3. Create an OAuth client of type **Desktop app** and download its JSON file.
4. Run `mkdir -p ~/.config/openmontage/youtube` and move that `client_secret...json` file into the folder.
5. Install the sign-in library: `.venv/bin/python -m pip install -r requirements-youtube.txt`
6. Sign in: `.venv/bin/python -m tools._youtube.cli login read`. Choose your channel and tick every box.

Signing in also switches on YouTube's daily thumbnail reports for the channel.

## Where things are kept

| Place | Contents |
|---|---|
| `~/.config/openmontage/youtube/` | App key and sign-in. Secret: outside the repo, readable only by you. |
| `projects/_youtube/channel.json` | Channel ID, report job and video links. No secrets; ignored by Git. |

## Disconnect

`.venv/bin/python -m tools._youtube.cli disconnect --yes` cancels access and deletes the sign-in and the YouTube data. Do this before switching to another channel, because the first sign-in locks the channel.
