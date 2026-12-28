# Product roadmap

**Goal: more workouts done.** Accurate tracking supports that, but most missed sessions are lost
before the first set. So the order below is: make starting easy, make missing cheap, then make
progress visible.

**The number to move:** weeks with 3 or more sessions of any kind (lift, run, swim, mobility).

## Now: get the workout started

| # | Idea | Why it gets you moving | Size |
|---|------|------------------------|------|
| 1 | **"How long have you got?"** 15 / 30 / full on Today. Keeps the main lifts, trims sets, turns accessories into supersets. | "No time" stops being a reason to skip. A short session still counts. | M |
| 2 | **Weekly goal in place of the daily streak.** "2 of 3 this week", a streak of weeks, and one automatic pass a month. | A daily streak punishes rest days and breaks for good after one bad day. | S |
| 3 | **Comeback mode.** After 7+ days off, offer about 10% less weight and fewer sets; after 14+, about 20%. | The first session back is the one most often put off, and today it asks for full weight. | M |
| 4 | **Quick log.** Two taps for a walk, bike ride, class or sport: type and minutes. All of it counts toward the weekly goal. | General activity should be as easy to log as a planned lift. | S |

## Next: stay on track

| # | Idea | Why | Size |
|---|------|-----|------|
| 5 | **Reminders** at your usual training time, naming the session and its length, sent only if nothing is logged. Needs web push and a Supabase scheduled function; on iPhone the app must be on the Home Screen. | The app can't currently reach you unless you open it. | L |
| 6 | **Plan the week on Sunday.** Drag sessions to days, see clashes such as heavy squats before a long run, export to your calendar. | A session with a time attached is far more likely to happen. | M |
| 7 | **Swap for what's free.** One tap for the same movement with other equipment (barbell row → dumbbell row), with a starting weight. | A busy rack or a hotel gym doesn't end the workout. | M |
| 8 | **Weekly recap.** Sessions, minutes, PRs, and one suggestion. | Shows the effort adding up, and restarts the week. | S |

## Later: better training

| # | Idea | Why | Size |
|---|------|-----|------|
| 9 | **Stall handling.** Three misses in a row at a weight → offer a 10% back-off, a new rep range or a swap. | A plateau currently repeats forever, or a rule cuts weight on the first miss. | M |
| 10 | **Per-side logging.** Left and right reps for one-arm and one-leg work; the weaker side sets the progression. | Landmine press, split squats and rows only record one number now. | M |
| 11 | **Assisted lifts.** For assisted pull-ups, less assistance is progress. | Charts and PRs currently read them backwards. | S |
| 12 | **Balance view.** Weekly sets per muscle, plus easy and hard cardio minutes against a target. | Shows gaps across lifting, running and swimming together. | M |
| 13 | **Apple Health / Google Health Connect.** A web app can't read these, so this belongs with the [iOS app](IOS_IMPLEMENTATION_SPEC.md). | Walks and watch workouts would log themselves. | L |

**Start with 2 and 4** (small, and they change what counts as success), **then 1 and 3.**

**Not planned:** social feeds, badges for their own sake, calorie tracking. They add upkeep
without getting you to the next session.

---

## How progression works

| Type | Weight goes up when | Otherwise |
|------|---------------------|-----------|
| Single | every set hits its reps | repeat |
| Double | **every** set reaches the top of the range; reps then reset | each set aims for one more rep; a set at the top waits |
| Rep ladder, Reps → Sets | never; the next step adds reps or sets | repeat the step |
| Program rule (`squat += 5`) | the rule's condition passes | `else` runs only if a set fell below its range |

- Jumps are the next weight your equipment can load (Settings → Equipment).
- Using less than the prescribed weight doesn't count as a hit.
- Deload weeks, held lifts and unfinished lifts don't progress. For lifts without a program rule, neither does a 5/5-effort session.
- Editing a workout re-judges it. Undoing the latest one puts the weights back.

**Supersets** go A1 → B1 → rest → A2 → B2 → rest. The changeover is 15s by default; after each
round you get the longest rest any exercise in it asks for.

## Landmine lifts

Any exercise with "landmine" in its name is loaded on one end of the bar.

- **Log bar + plates**, e.g. an empty 45 lb bar with one 10 = **55**. It's exact and repeatable.
- **"In hand" is an estimate**: half the bar plus about 85% of the plates, so 55 feels like 31 lb.
  It varies with bar length, grip and angle, so it's never used for progression.
- **Use double progression, 8–12 reps per side, then +2.5 lb.** One plate goes on, not a pair, so
  small jumps are possible. They matter: 45 → 50 on the bar is about 23 → 27 in the hand, or +19%.
