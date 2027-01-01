# Sound in GrigDesk Qt

Open **Tools → Sound** to record a line, draft a request for an effect or music,
compare takes and download a WAV file. No video is required. On a narrow screen,
use the list above the editor to switch sections.

## Before you begin

Connect to a machine with **Sound** enabled. Direct speech synthesis requires the
[voice](voice.md) package on the server. Choose an available service.

- **QwenCloud Token Plan** uses your subscription. In [Qwen settings](qwen.md), open
  **Access → API service and region**, choose **QwenCloud Token Plan** and save the
  subscription key. A manual model catalog requires a separate key for voice.
- **Qwen Model Studio** uses the paid API in Singapore. Subscription keys cannot be used
  here. GrigDesk never retries a failed subscription request through the paid API.
- **Piper** and **Silero** run locally on the server after you install the engine and voices.
- **Codex Sound** opens a chat draft. Check that the selected Codex model has access
  to the Sound plugin in that chat.

## Record a line

1. Under **Speech**, choose a service, language and voice. In a large catalog,
   search by name and select a voice from the list.
2. Enter the script. If stress marks are available, place the cursor before a vowel
   and click **Stress**. Click again to remove the mark. Stress is experimental in Qwen.
3. Choose a pace and fill in the delivery instructions if the service supports them.
   For example, ask the speaker to pause after the first sentence.
4. Check the billing method next to the service. **Create take** sends the script
   to the selected engine once. Change the voice or pace and create another take to compare.

## Get audio through Codex

Choose **Codex Sound** for speech. For **Effects** and **Music**, describe the sound
and choose an approximate duration. Each section keeps its own draft.

Click **Draft a Codex request**. A new chat opens with the draft.
Review and send it yourself. If no model is listed, you can copy the request.
Opening the chat does not start generation.

Select ▶ in the audio card or **Listen** in the reply. Once the file loads,
select **Add to Sound** in the player.
Choose a category and click **Add take**. The studio stores a separate copy.
If the button is missing, check that the audio file is in the conversation workspace
or run results. User attachments and videos cannot be imported this way.

## Result

Play a take in its row. Click the waveform to start at a specific point in the built-in player.
Devices without a built-in player open the system player. Select a take and choose
**Download WAV** or **Add to library**. Search the library by text shown on the card,
voice or service. Removing the star keeps the recording in the takes list.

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
