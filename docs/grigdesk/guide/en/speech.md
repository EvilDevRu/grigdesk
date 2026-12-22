# Dictation and meetings

Dictation enters text. Meetings processes audio/video into transcripts and tasks.

## Before you begin

Grant microphone access on your device. Prepare the server environment and model in Speech settings
for server recognition; browser recognition availability depends on the device.

## What to do

1. Check recognition readiness in Speech, install offered components and wait for the model download.
2. Start the composer's microphone, speak, stop recording and review text before sending.
3. Open video/meetings and add a recording; several files can form one meeting.
4. Wait for transcription and analysis, review topics/frames, edit tasks and choose project/assignee.
5. Check task splitting and attached materials before confirming creation.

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
Browser and server recognition have different capabilities; unavailable recognition is not success.
Presentation narration uses the voice package. Install Piper/Silero with the section’s button;
cloud Qwen uses keys from the server environment. Choose a voice in the video editor.

In the Android probe APK with a local machine, choose a model under Settings → Speech,
select Install, and confirm. The model downloads to the device and runs offline on the CPU.
To set up speech again later, choose Update.

## Related articles

[Settings](settings.md) · [Tasks](tasks.md) · [Presentations](showcase.md)
