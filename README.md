# Pi Scheduler

Schedule a prompt or slash command in a running [Pi](https://pi.dev/) session.

## Install

```sh
pi install git:github.com/olsh/pi-scheduler
```

Start Pi or run `/reload` in an open session.

## Use

Ask Pi: “In 10 minutes, remind me to check the build.” Pi can call `schedule_wakeup` with a delay from 60 seconds to 24 hours and a prompt to send. You can schedule a skill command such as `/skill:review` if you have that skill installed.

- Run `/wakeups` to list upcoming timers. The footer shows the next one.
- Run `/wakeups cancel <key>` to cancel one wakeup, or `/wakeups cancel` to cancel them all. You can also ask Pi to cancel one using `cancel_wakeup`.
- Schedule a new wakeup with the same key to replace the old one. If you omit the key, Pi derives it from the first word of the prompt.

Wakeups run once. If Pi is busy when a timer expires, the wakeup waits for the current run to finish. Keep the session open: quitting Pi, reloading, or switching sessions clears all wakeups.

## Test

With Node.js 24 or later:

```sh
npm ci --legacy-peer-deps
npm test
```
