# Dictation and meetings

Dictation enters text. Meetings processes audio/video into transcripts and tasks.

## Before you begin

Dictation requires a connected server with speech recognition configured.
Your device records the audio and the selected server transcribes it.
On Linux, make sure `parec` is available. On Android, allow GrigDesk to
record audio the first time you tap the microphone.

### Installing a dictation model

1. In the selected computer’s settings, open **Speech and meetings** → **Speech models**.
2. Select a model and apply your changes. Try `small` first. The Windows build needs
   about 190 MB for `small` or 540 MB for `medium`.
3. Click **Install** and confirm the download. Use **Update** if the environment already
   exists or you have selected another model. Closing settings does not stop installation.
4. While **Checking speech recognition…** is displayed, wait for the selected model to
   become available. If the check fails, click **Retry loading** to check the status
   again without reinstalling the model.
5. You can start dictating as soon as the model is ready. On Windows, allow desktop apps to access the
   microphone in system privacy settings.

If chat prompts you to install a dictation model, open **Speech and meetings → Speech models**.
Select **Install** or **Update**, wait until the model is ready, then dictate again.
On Windows, select **Install** again after removing speech recognition. GrigDesk checks
the cached model and reuses it if the file passes verification.

The Windows package processes recorded dictation on the server CPU without a Python installation.
Meeting transcription requires a server configured with Python and FFmpeg. The server owner
manages external environments. Removing speech recognition preserves your models and dictionary.

## What to do

1. Open a chat. At the bottom of the message box, tap the **microphone just left
   of the send arrow**. The microphone is hidden in demo mode. If recording did
   not start after you granted permission, tap the microphone again.
2. You can dictate for longer than a minute. When you finish, tap the red square
   that replaced the microphone to transcribe your speech. To cancel recording,
   tap the ×, leave the chat or minimize the app.
3. Review the draft. The transcript is appended in the conversation where you
   started recording. You decide when to send the message.

Long recordings need free space on your device. Once you stop recording, GrigDesk
sends the audio to the server in parts. If transcription is interrupted, your draft
keeps the text the server has already returned.

### Working with a meeting in the Qt client

1. Open Tools → Video. Choose up to 12 audio or video files, each up to 3 GiB.
   Check the order of the parts and use the arrows to rearrange them if needed.
2. If a model is configured in the plugin, check the Draft tasks switch.
   When enabled, the server sends the transcript to that model. You can add instructions.
   Select Start transcription. You can visit other sections while processing continues.
3. In Review, search for a phrase and select it to jump to that point in the recording.
   Switch to Full text, copy the transcript or save it as a TXT file.
   Use Create draft to prepare a task manually even without a model.
4. In Tasks, check the text, tracker, project and people. Choose a frame or clip if available.
   Review the list and confirm before submitting one task or the entire batch.

In a small window, use the top row to switch between Recording, Review and Tasks.
Select **+** to the right of the steps to confirm starting a new meeting.

Playback requires the original files and a build with Qt Multimedia. Transcripts and tasks work without it.
Drafts stay in this window until you start a new meeting, switch machines or disable the section.
If a creation receipt is missing, check the tracker before allowing another attempt.

## Result

Text is editable and tasks are created after human review. Meeting analysis survives leaving the page.

## Limits and recovery

Model downloads need network and disk space. Use the stated settings reason for Python/dependency failures.
Presentation narration uses the voice package. Install Piper/Silero with the section’s button;
cloud Qwen uses keys from the server environment. Choose a voice in the video editor.

In the Android probe APK with speech components and a local machine, choose a model under Settings → Speech,
select Install, and confirm. The model downloads to the device and runs offline on the CPU.
To set up speech again later, choose Update.

## Related articles

[Settings](settings.md) · [Tasks](tasks.md) · [Presentations](showcase.md)
