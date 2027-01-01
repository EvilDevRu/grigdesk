# Usage forecasts

The executor popover estimates whether the current quota window will last until reset at the observed rate.

## Before you begin

Enable the Usage forecast system plugin and collect numeric account measurements.
Automatic quota refresh is off by default in executor settings: new samples then come only from manually
pressing ↻ for an executor. Existing snapshots keep their original timestamps.
Enable the switch and Apply for background collection.

## What to do

1. Open an executor's popover in the top bar.
2. Compare reset time, current rate and projected usage. Long windows use the average rate;
   short windows use the current rate.
3. If no forecast is available, gather measurements with ↻ or enable automatic refresh.
   Flat usage means no substantial observed change over the interval.
4. In plugin settings, select executors and background sampling without open windows.
   An empty selection means all; the global automatic-refresh prohibition takes priority.
5. Disable placement to hide the block alone; disable the plugin to stop collection.

## Result

The forecast helps plan work while keeping measured quota separate from predicted future consumption.

## Limits and recovery

Network failures preserve the last successful data and mark it stale.
GLM, DeepSeek and Tripo checks run separately from the main server and time out if stuck.
The next check requires enabled automatic refresh or a manual request.
Codex Reset uses similar protection when supported by its installed core and plugin;
its external statistics are controlled separately. Chat and statistics requests are independent.
Insufficient samples or an unknown reset time cannot guarantee enough quota.
DeepSeek shows a separate prepaid-balance forecast. Account use on other machines also affects remaining quota.

## Limits in GrigDesk Qt

In the [GrigDesk Qt client](installation.md#grigdesk-qt-client), select the group of
provider icons in the top bar to compare how much of each quota is used and the time to reset.
For prepaid accounts, “Balance” appears in place of the period. The amount in the account
currency lines up with the start of the bars.
For Tripo, this row shows available credits and any reserved credits.
The available amount already excludes the reserve.

Select the gear next to “Provider limits” to open **Settings → Agents → Overview** directly.

If [Qwen](qwen.md) temporarily fails to load its models, its icon stays in the top bar
while it is installed. To refresh the model list, select ↻ in **Settings → Agents → Overview**.
Quota checks run separately.
If QwenCloud Individual shows “Sign in required”, select the key icon and
[sign in again with your current model key](qwen.md#sign-in-again-in-grigdesk-qt).
Dimmed values are from the previous check.

The small download arrow immediately after a name opens the [update confirmation
for that agent](settings.md#update-an-agent-in-grigdesk-qt). You can use it even if
limits fail to load. Select ↻ on the right to measure the quota.
Hover over the arrow or key to see a tooltip. The icon changes color.

The percentage to the right of each bar in the “Used” column shows how much you have spent.
If 2% remains, the bar shows 98% used. In very narrow windows, the bar moves below the number.
The bar is teal, turns orange when 10% or less remains,
and red at zero. Dimmed bars and gray values are out of date. A dash means the value is unknown
or does not apply; it does not mean the limit is exhausted.

The Codex row shows your banked resets. Zero means none are available. A dash means
the measurement did not include a count. Select ↻ next to Codex to check again.
Viewing the balance in Qt does not spend a reset.

With Codex Reset and its provider panel placement enabled, the row also shows how
long ago the last global reset occurred. A check mark highlights it for 24 hours.
Select **Forecast** for the local event time and probabilities over 24 and 48 hours.
The optional second row estimates the chance of a global reset or a new banked reset
grant, including both happening. A grant on monitored accounts does not confirm
a grant on your account. The panel remembers whether you expanded the forecast.

When a global reset deadline is announced, the panel shows its local date and
time, a countdown and the source’s estimate if available. The reset may happen
earlier. This estimate is separate from your personal quota schedule and the
24- and 48-hour forecasts. The countdown stays visible with the forecast collapsed.

When at least one day remains, the timer shows full days separately. For example,
`1d 03:08:19` means 27 hours, 8 minutes and 19 seconds. The label rounds the
local time up to the next minute. The timer counts down to the exact deadline.
If the plugin reports a new deadline, the open panel updates automatically.

If no reset deadline is available, Codex Reset may report how long the site
will watch for confirmation. In that case, “Observation window ends” appears
below your banked resets. Reaching zero does not confirm a reset. The timer
stays hidden without fresh data for either time. The ↻ button refreshes only
your personal quota.

The window receives updates even when the panel is closed. Disabling the plugin or hiding its placement hides the global reset and
forecast. Your banked reset count stays in the Codex row.

The main app offers usage forecasts based on your rate of consumption.

With auto refresh enabled, the server checks quotas when the client starts
and when you switch machines. The panel and settings share the latest snapshot
for the selected machine. Reopening the panel makes no requests. Existing values
stay on screen during a check.

If a row says “Not checked” or you need new data, select ↻ next to that provider.
Only the arrow in the selected row spins during the check. With animations off,
the arrow stays still and highlighted. A check mark briefly replaces the arrow
when a new reading arrives.
If checks are temporarily paused, the button becomes available at the time
shown. If the panel fails to load, select Retry to read the saved measurements
again.

## Related articles

[Context](chat-context.md) · [DeepSeek](deepseek.md) · [Plugins](plugins.md)
