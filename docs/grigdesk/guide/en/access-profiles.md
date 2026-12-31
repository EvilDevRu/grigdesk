# Executor access profiles

A profile saves one executor connection. Several can be saved, with one active at a time.
The selection applies to conversations, service calls and pipelines.

1. Open Settings → Agents, choose an agent and open the Access tab.
2. Select Add profile, enter a name, choose a sign-in method and select Continue.
3. For API access, fill in API key or Coding Plan API key and select Submit.
   For CLI access, follow the wizard. Entering a code on a website and pasting a code
   from a website are different steps.
4. Wait for verification and the “Profile saved” message. Opening a link alone does not confirm sign-in.
5. The first verified profile is selected automatically when the executor is idle.
   If the executor is busy or you add another profile, select Activate when it is idle.
   You may see “Checking access…” while GrigDesk refreshes the executor list.
   If you see “Access unconfirmed”, check the server connection and refresh the list.
   There is no need to enter your key again.
   A check mark means the selected profile is ready to use. Removing the program changes this
   status to Not installed. Installing the program and signing in are separate steps.
   In the top-bar executor menu, connection buttons sit below limits and forecast in a shared segmented control.
   The active connection is filled; overflow connections are under “…”. Clicking the current one does not switch again.
   The row appears only with multiple accounts. The header gear opens settings for managing connections.

Add profile is above the list. The circular arrow restores sign-in, the pencil opens Edit profile,
and the bin deletes an inactive connection after confirmation. The name and new API key share one dialog.
To rename only, leave the key empty and select Save: the current key is kept, running agents continue,
and readiness and statistics are preserved. A new key is verified before saving; if account confirmation
is needed, the name and key change together after confirmation. Buttons match the Settings dialog.
These actions save immediately without the general Apply button.

GLM API and Coding Plan profiles have distinct keys and statistics. DeepSeek sign-in warns if account identity
cannot be determined. The old key remains until confirmation; cancelling changes nothing.
Confirmation preserves the profile and history but begins new executor memory with a note.

Restore sign-in affects the chosen profile without activating an inactive one.
To delete the active profile, first select another. Switching is available only when the executor has no active
conversations or unfinished pipelines. Work, approval waits, background work and sleep count as activity;
a paused pipeline also holds access. Disabled buttons explain why and update automatically when work ends.
A launch that never happened (the engine exited before creating an attempt, for example because the stand
was busy) does not hold the pin: the task can be launched again right away with the currently selected profile.

After you tear down an environment, GrigDesk checks the archived record against the engine ledger.
Once the ledger confirms that the previous attempt ended, you can switch profiles or launch the task
again. Access stays pinned if GrigDesk cannot confirm that the attempt ended.

"Sign-in required" appears when an executor call was rejected for authorization.
A later successful quota check with the same connection clears the mark automatically:
access is proven by the profile's current credentials, which are never substituted.
Until a check succeeds, the mark stays until sign-in is restored through the wizard.

After connection loss, the wizard checks the actual outcome without resending the key.
Retry interrupted or expired sign-in. The wizard verifies the sign-in protocol, not only the CLI version:
verified versions are accepted immediately, a new version after comparing its app-server schemas with the verified ones.
A changed protocol or unavailable schemas show a reason and preserve previous access.
Failed executor sign-in does not sign you out of GrigDesk or automatically choose another account.
When an old GLM key fails and accounts cannot be compared, replacing it requires confirmation after key verification.
After cancelling CLI sign-in, wait for confirmation in the wizard. The server stops the process
and finishes handling replies it already received. A late reply cannot undo your cancellation.
Until the process exits, new turns, profile switching and another sign-in may be unavailable.

A lost response is resolved before the next action. Another profile cannot inherit an unresolved attempt.
Unknown outcomes survive window reload without saving secret input.
Network errors, rejected keys, rate limits, expired codes and save failures are explained separately.
The wizard stays open if cancellation cannot yet be confirmed.

Real CLI sign-ins and quotas depend on version and account. Synthetic automated checks do not replace verification
with the account owner. Incomplete input survives settings-page navigation.
Finish or cancel the wizard before general Apply. Closing settings or losing authorization clears secret fields.
An existing profile's mode is fixed; add another profile for a different mode.
Refreshing the same account's token preserves its forecast.
