# Presentations and videos

Turn finished work into a script, narration, interface recordings and MP4 with
separate subtitles. A video can be created before choosing an environment.

## Before you begin

Presentations is enabled by default. Check the recording browser, ffmpeg, storage and script model.
Use a suitable voice or your own audio. Cloud speech and model requests may send
text to providers and incur charges.

## Create a video from a task in GrigDesk Qt

1. On the [board](tasks.md), open a completed task and select **Create presentation**.
   To start without a task, go to **Tools → Presentations → New video**.
2. Check the title and description. For the primary board, Qt fills in the numeric task
   ID. The server can also use that number to read the title and description from
   the tracker. Tasks from other boards supply text only.
3. Choose an audience and approximate duration. Describe the result you want to show,
   such as where a customer can see a delivery discount. Under **Where to stop**,
   enter “Show the total before confirming the order.” These are script instructions.
   Use an environment with test data.
4. Check the environment, voice and speech rate. Qt suggests a sandbox when exactly
   one ready sandbox matches the primary task number. Editing the number clears
   the automatic choice. Pick another environment or leave the field empty
   and select **Save draft**.
5. Select **Prepare script**. The agent may already perform actions on the environment
   at this point. You start video production separately. Review each scene in the strip.
   On narrow screens, use the **Plan**, **Scene** and **Video** tabs. Use **Edit scene**
   to adjust the narration, on-screen caption and subtitles. To replace the script,
   open video settings and confirm another analysis.
6. Select **Record and assemble**, or **Assemble video** if the clips are current.
   You can visit another section or stop production. After a connection failure,
   **Check production** retrieves the status of the original run.
7. Select **Watch** to open the result in your system player. Save the MP4 and, if
   available, SRT subtitles. Check that you are reviewing the latest version.

Demo mode simulates this workflow with sample data. It produces no downloadable files.

## What to do

1. Click New video in the section header. The editor opens; creation does not start a build.
2. Choose a permanent project environment or sandbox and click Attach environment.
   Running-attempt and unresponsive-interface warnings are shown before attaching.
   Use Open sandboxes to raise an environment in its own section.
3. Choose a voice and supported pace before analysis. Install Piper or Silero in
   voice settings. For Qwen cloud, [set the key in the server environment](voice.md#before-you-begin). Size and license
   are shown before installation. In Video voice, click a flag to see every voice
   that supports that language. Click All to clear the flag filter. Search by voice
   name, ID, or language name, such as `Russian`. Language names in Russian and
   English work with any flag selected. Listen to a sample in the voice's primary language. Write
   narration in one of the languages supported by the selected voice.
4. Enter an optional B24 task number and a note describing what to show.
   Apply selection saves the source and starts a full run for an empty video.
   Analyze again can prepare the script separately. The model proposes a brief
   and scenes; the server verifies actions on the environment and explains failures.
5. Select scenes in the horizontal timeline. Edit narration, captions and subtitles,
   reorder scenes or delete them. Drafts survive scene selection; Build video saves
   them first. Reshoot scene rerecords its entire continuation chain. A continuation
   keeps dialogs and selected rows from the preceding scene.
6. When changing engines, confirm rewriting narration. Unsaved edits are saved first;
   text adapts to the voice while scenes and actions stay. Manual cue bindings are
   re-linked. Declining preserves input. After failure, use Rewrite narration for voice.
   Scenes with uploaded audio remain untouched.
7. Supported voices use `+` before a stressed vowel. Put common words in the dictionary
   and special pronunciation in a local correction. Silero needs numbers and Latin
   text spelled out; Token Plan stress support is experimental.
8. Click Build video. Current clips are reused. After removing an environment,
   assembly remains available when saved clips and recording journals are current
   and the script source is unchanged. Narration edits regenerate TTS without
   rerecording such clips.
9. Watch and listen to the full result; download MP4 and separate SRT.
   Speech checks can detect silence and missing words, but do not prove intonation or stress.

On the main page, use Find a video to search by title or environment.
In an empty editor, environment, voice, and source settings sit side by side on wide
screens and stack on narrow screens. Once scenes exist, settings move to the right,
or below the scenes in a narrow workspace. Expand How the line sounds and Speech
and actions for additional scene fields; collapsing them preserves your input.

## Narrate a selected scene

In the editor, select a scene and click **Sound**. Its script opens in the [studio](sound.md).
Listen to the takes, select one and click **Insert into scene**. Check the video,
scene and script. Confirm the replacement if the scene already has a recording.
Use **Change take** to reopen the studio. The script and subtitles stay unchanged.
Select ▶ in the scene inspector to play the recording. Select a point on the waveform
to start there. For recordings without a waveform, use the slider once the file loads.
The next build reuses the saved copy
even if you delete the take from the studio.

## Result

The card stores the video, scenes and subtitles. The previous file remains available
while rebuilding and is clearly labelled. Reloading the interface preserves saved build progress.

After text edits, reshooting can first recheck the saved script with the model.
The new shared verification result marks other scenes’ previous clips stale;
the next full build rerecords them. The clips remain available until that build.

## Limits and recovery

A missing address, foreign environment or changed generation requires another explicit choice.
Warnings do not bypass ownership checks or environment leases. Wait for the video's active
work to finish, or cancel it, before changing its environment.

Changing the source requires new analysis. Action, policy or data changes may need new
recording; mark external data changes with Data updated. Text or voice changes stale audio;
caption changes stale final output. Uploaded audio is never resynthesized. Concurrent
edits reload the card while preserving the draft for a human decision.

Network/key readiness does not prove a paid synthesis succeeded. Verify real model
installation and speech quality on your machine. Download important results before retention
expires, normally after 30 days without changes. Automatic channel delivery and
frame-by-frame verification of the final MP4 are not connected yet.

## Related articles

[Sandboxes](sandboxes.md) · [Speech](speech.md) · [Plugins](plugins.md) · [Troubleshooting](troubleshooting.md)
