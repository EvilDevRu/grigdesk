# Sound in GrigDesk Qt

Open **Tools → Sound** to record a line, draft a request for an effect or music,
compare takes and download a WAV file. No video is required.

In a wide window, the editor stays on the left while you switch between **Takes**
and **Library** on the right. In a narrow window, choose **Takes** to listen, then
**Editor** to return to your text. On a phone, use the list at the top to pick a recording
type or open **Library**. Switching views keeps your text and settings.

## Before you begin

Connect to a machine with **Sound** enabled. Direct speech synthesis requires the
[voice](voice.md) package on the server. Choose an available service.

- **QwenCloud Token Plan** uses your subscription. In [Qwen settings](qwen.md), open
  **Access → API service and region**, choose **QwenCloud Token Plan** and save the
  subscription key. With a manual model catalog, [configure a separate voice key](voice.md#before-you-begin).
- **Qwen Model Studio** uses the paid API in Singapore. Subscription keys cannot be used
  here. GrigDesk never retries a failed subscription request through the paid API.
- **Piper** and **Silero** run locally on the server after you install the engine and voices.
- **Codex Sound** opens a chat draft. Check that the selected Codex model has access
  to the Sound plugin in that chat.

## Record a line

1. Under **Speech**, find **Voice settings** below the script. If you see a summary,
   tap the voice name to expand it. Choose a service, language and voice. In a large
   catalog, the **Voice** field shows the number of matches. Enter part of a name or ID
   and pick a voice from the list. Clear the search to keep the previous voice.
2. Enter the script. If stress marks are available, place the cursor before a vowel
   and click **Stress**. Click again to remove the mark. Stress is experimental in Qwen.
3. Choose a pace and fill in the delivery instructions if the service supports them.
   For example, ask the speaker to pause after the first sentence.
4. Check the billing method in the settings header. **Create take** sends the script
   to the selected engine once. The new recording appears at the top of **Takes**.
   To compare versions, return to the editor, change the voice or pace and create another take.

### Russian voices in QwenCloud Token Plan

Select Russian to see **Long An Huan** first. You can also try 597 voices marked `RU*`
with Russian text. Their original samples are in English or Chinese. You may hear an accent.
For example, enter `Olivia` and select **Olivia Lin** marked `RU*`. Voices with Chinese names
also show the last part of the ID in Latin letters.

Browsing and searching use no quota. Each take uses subscription quota, including trials.
Start with a short line and check the pronunciation. The 597 voices have not all been
individually tested. If you see only Long An Huan, check the [voice](voice.md) version
on the connected machine and update the CLI, server and client together.

## Get audio through Codex

Choose **Codex Sound** for speech. For **Effects** and **Music**, describe the sound
and choose an approximate duration. Each section keeps its own draft.

Click **Draft a Codex request** (**Draft in Codex** in a narrow editor).
A new chat opens with the draft.
Review and send it yourself. If no model is listed, you can copy the request.
Opening the chat does not start generation.

Select ▶ in the audio card or **Listen** in the reply. Once the file loads,
select **Add to Sound** in the player.
Choose a category and click **Add take**. The studio stores a separate copy.
If the button is missing, check that the audio file is in the conversation workspace
or run results. User attachments and videos cannot be imported this way.

## Result

Play a take from its card. Click the waveform to start at a specific point in the built-in player.
Devices without a built-in player open the system player. Select a take and choose
**Download WAV** or **Add to library** (the star) at the bottom.
The take card shows the pace when it differs from normal. The **Library** tab counts
all saved recordings.

In **Library**, search by text shown on the card, voice or service. Open **All types**
and select speech, effects or music to narrow your search. If there are no matches,
**Reset** clears both the search and the type filter. Removing the star keeps the recording
in the takes list.

For speech, choose **Insert into scene**, select a video and a scene,
check the script and confirm. You can also open **Sound** from a selected scene in
[Presentations](showcase.md). The narration opens in a separate draft.
The video keeps its copy even if you delete the studio take.
Rebuilding the video reuses that audio without synthesizing the scene again.

## Limits and recovery

- If Sound reports that the voice package is unavailable, check it on the connected machine.
  In a source checkout, run `bin/utilities/voice engines` from the project root.
  The server distribution includes the command at `bin/voice`.
  If the server sets `GRIGDESK_SHOWCASE_VOICE_BIN`, check the file at that path.
  The `engines` command reports readiness without using your quota. [How to build voice](voice.md)
- Takes stay on the connected machine until you delete them. The server creates
  one take at a time. The studio allows 128 takes and 2 GiB including space reserved for
  the next file. After a connection failure, refresh the list before trying again.
- Import files up to 5 minutes and 64 MiB. Converting MP3, FLAC, Ogg, M4A, AAC, WebM,
  AIFF, AMR, CAF, WMA and some WAV files requires FFmpeg on the server.
  Scene limits can be stricter.
- Each scene has one narration track. Inserting a take replaces the audio and preserves
  the script and subtitles. Download effects and music separately.

## Related articles

[The voice command](voice.md) · [Qwen](qwen.md) · [Chats](chats.md) · [Presentations](showcase.md)
