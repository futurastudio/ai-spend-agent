# Changelog

All notable changes to `ai-spend-agent` (and the `@agent-finops/*` packages)
are documented here. Versions follow [semver](https://semver.org). Public
release tags identify the Git source for tagged npm releases; 0.5.6 is the
historical untagged exception, and `v0.9.16` is a tag that was never
published (see its section).

## 0.9.22 (unreleased)

- **A Codex session can no longer make every run hang.** Codex sessions are read
  from the end, 16 MB at a time. When a line break was the very first byte of such a
  step, or of the whole file, the receipt and `glance` never finished and kept a
  processor busy, and so did every run after that while the session stayed the same.
  It mostly takes a session larger than 16 MB. Every version since 0.6.1 has this
  fault; only `workspace push` reads these files another way.
- **`workspace push` no longer stops over a sub-agent's early copy of a reply.**
  Claude Code opens a sub-agent's transcript with the parent reply that started
  it, and can write that copy before the reply is finished, with a placeholder as
  its output count. The reader took the two copies for contradicting evidence, so
  the push, including the daily sync, failed with `unsupported_token_shape` and
  sent nothing, and receipts left that reply's cost out. A copy whose stop reason is
  still `null` now gives way to the finished reply when every other count agrees, so
  a total can go up after the update. Any other disagreement still stops the push.
  Saved scan results are read again once after the update.
- **A slow read no longer makes a batch too old to send.** `workspace push` signed
  its batch with the time the command began, and Workspace refuses a batch signed
  more than 10 minutes ago. Daily sync reads at low priority, so on a busy machine,
  or one that slept partway, the reading alone could take longer. The batch is now
  signed when its facts are ready, and holds the same closed days as before.
- **Daily sync needs one command after the update.** The daily job keeps the version
  that set it up, so neither fix reaches it by itself. Run
  `npx aibill@latest workspace push --schedule daily` once on each machine that has it.
- **A normal run no longer reads every Claude Code transcript.** To find unused
  tools and context problems, each run read all of them in full, however old, and
  the very first run read them twice. What a transcript says about tool use now
  stays in the private cache until that transcript changes. On a machine with 7 GB
  of Claude Code transcripts, a normal `glance` went from about 37 to 8 seconds and
  from 2.8 to 1 GB of memory, and the very first one from 67 to 34 seconds. The
  first run after the update reads every transcript once more.
- **The very first run no longer waits for the disk after each transcript.** With
  3,000 small transcripts it went from 41 to 3 seconds. What two readers of one run
  save at the same moment is kept as well; before, one could undo the other, and the
  next run read those transcripts again.
- **Fewer secrets can reach the private cache.** A transcript can hold a key or
  pasted text where the name of a tool, command or file belongs. What the cache now
  keeps about a Claude Code transcript's tool use, it only keeps if every name in it
  looks like one. If one doesn't, the next run reads that transcript again. Names
  from Codex sessions, and file names from both agents, lose known keys, and a web
  address its sign-in, query and fragment, before they are kept or shown.
- **A deleted Codex session no longer leaves its prompts in the cache.** While a
  session over 64 MB isn't read to its end, the private cache also holds the text of
  its last prompts, up to 12, without known keys. Since 0.9.0 they stayed when such a
  session was deleted. Now the next receipt or `glance` removes them, at the earliest
  10 minutes after they were saved. If the sessions folder itself is missing or can't
  be read they stay, because its drive may only be disconnected.
- **Deleting a transcript clears part of the cache.** The next run removes what was
  kept about the tool use of a deleted Claude Code transcript. The rest stays for both
  agents, as before: token counts, times, model, project, a short label for what the
  session was about (up to three words from your prompts, or its title), names of
  files it worked on, and for Codex the tools and MCP servers it used. Deleting the
  folder `~/.aibill/cache` clears all of it, and the next run builds it again.
- **On Node.js 24, the receipt and `glance` no longer miss usage.** Node.js 24 also
  ends a line at U+2028 and U+2029, two rare characters that can stand inside pasted
  text. A reply on such a line was reported as unreadable and its tokens were not
  counted. Usage saved before the update is counted once more.
- **`glance` remembers where the newest session works.** A few runs after that
  session's last reply it took an older session's folder, or none. It then left out
  the project's MCP servers and skills and could call the context healthy, and
  `glance --project` dropped a running token test.
- **A leftover `.git` folder above `~/.aibill` no longer turns the cache off.** The
  cache asks Git whether a repository around it tracks it, and stays off when Git
  can't say, so every run was a very first run. When Git finds no repository there
  and the `.git` folder holds no index, nothing was ever tracked, and the cache works.
  A damaged repository that has an index still keeps it off.
- **New fields from OpenAI and Cursor no longer look like a fault.** In December
  OpenAI added a list price, the model and three more labels to its cost rows, and
  Cursor added totals to its team spend. The amounts stayed right, but
  `doctor --sources` showed the source as failed over an "unknown field". The tool
  knows these fields now; what OpenAI charged stays the only figure it counts, never
  the list price. An OpenAI cost row without a quantity, which OpenAI allows, no
  longer marks the whole read as incomplete. An old message goes away with the next
  `sync-provider`.
- **A GitHub Copilot seat that turns up on two pages is kept.** The two copies could
  get slightly different times. They were then taken for a contradiction, and both
  were left out.
- **Claude Opus 5.6, Claude Sonnet 5.6, GPT-6.3 Astra and Gemini Helium have a
  price.** Until now the tool counted their tokens, left their cost out of the total
  and said so. If you use them, your totals go up, also for sessions from before the
  update. Each has the rates of the model before it: Claude Opus 5.5, Claude Sonnet
  5.5, GPT-6.2 Astra and Gemini Hydrogen. They count from the day each model came
  out: December 21 for both Claude models, December 11 for GPT-6.3 Astra and
  December 18 for Gemini Helium. One gap stays, as on GPT-6.2 Astra: when a single
  Codex request goes over 272,000 tokens, that day's cost for the model in that
  project is still missing. The evidence is
  `provider-contracts/model-pricing-2026-12-27.json`.
- **All 19 provider pages were read again on December 27.** No rate the tool already
  used has changed. The review is
  `docs/sources/provider-contract-review-2026-12-27.md`.

## 0.9.21 (2026-12-06)

- **Promotes self-serve machine pairing (`0.9.20`) and prior-month lookback to `latest`.**
  - `workspace push` widens its initial lookback window to the start of the previous calendar
    month (clamped to the machine grant's `collectionNotBefore`), so newly paired machines
    cover the full prior closed month on day one alongside Workspace's 62-day lookback window
    (PR #196).
  - Reviews and refreshes all 19 provider contract pages through 2026-12-06, adds OpenAI
    `completion_window` and GitHub Copilot AI-credit `organization` + token breakdown fields
    to strict connector allowlists, and aligns Google Gemini pricing markers after
    `gemini-2.5-pro` retirement (PR #200).
  - Guards Claude plan detection and `agent_plan` facts against stale `oauthAccount` metadata
    when `primaryApiKey` is set (PR #177).
  - Fixes linked Git worktree `displayName` derivation during `workspace connect` (PR #176).
  - Records final confirmed 2026-12-01 OpenAI `gpt-5.6-sol` post-promo rates (`$5/$30/$0.50`)
    and refreshes pinned provider contract sources (PRs #187, #188, #189).
  - Documents Glance macOS app build prerequisites (Swift 6.1+ / macOS 14+ SDK, PR #193).

## 0.9.20 (published on npm under `pairing-rc`, 2026-11-29)

- **A machine connects without an administrator.** `workspace connect`, run inside
  a Git checkout, now asks you to confirm that repository and puts its name and a
  hash of its folder path into the signed public request. With that, Settings →
  Machines can prepare the machine's connection itself when you choose Pair this
  machine; nobody has to admit the machine beforehand. The request carries no path,
  remote URL, file content or session fact, and confirming the repository does not
  permit any upload. This needs a Workspace with self-service machine setup turned
  on. Where it is off, the page refuses such a request, so the terminal prints, with
  every request that reports a repository, the command that replaces it with the
  prepared kind: `workspace connect --prepared --restart`.
- **`workspace connect --prepared`** creates the earlier kind of request, for a
  machine an administrator has prepared a project and reader for. It reports no
  repository and needs no Git checkout.
- **A kept request is never passed off as another kind.** An unfinished request is
  shown again unchanged until `--restart`. When it is not the kind the command asked
  for, the terminal now says which kind it is and the exact command that replaces it.
  A response for one kind is refused for a request of the other.
- **An expired request is replaced by one of the same kind.** For a request of the
  administrator-prepared kind, `workspace status` and the kept request now name
  `workspace connect --prepared --restart`. A plain `--restart` run inside a Git
  checkout makes a request that reports the repository, which a Workspace without
  self-service machine setup refuses.
- **The first push ends by offering the daily upload.** When Workspace accepts a
  machine's first push, the same terminal asks whether to upload every day from now
  on. It is the standing consent of `workspace push --schedule daily`, in the same
  words: it names what each fact carries (a UTC day, the agent, the model, the
  project name, a hashed folder reference, hashed session identities, a session count
  and token counts) and what it never carries. A yes installs the same per-user job;
  a no installs nothing. It is asked once. Later pushes from a terminal end with one
  line that names the command while daily sync is off. Nothing is asked by a
  scheduled run, on Windows, or on a system with no `crontab` command.
- **Daily sync is set up and removed only for your account's own home directory.**
  A user has one scheduled job, whatever `HOME` a command runs with. A command run
  with a different `HOME` (a scratch home, a sandbox) now refuses to change the
  system's scheduler and says so; before, it could replace or remove the real daily
  job, or install one pointing into that other directory. On removal, standing
  consent kept under that other directory is still withdrawn.
- **The disconnect question says what a disconnect still removes.** It used to say that
  a machine already disconnected in the browser had lost what it pushed already. A
  Workspace can now disconnect a machine and keep what it pushed, and keeps it too when
  a person's membership or role changes. The question now says: what was removed or
  discarded in the browser is already gone; what still counts is removed by this
  disconnect.
- Price GPT-6.2 Astra (`gpt-6.2-astra`: $8 input, $40 output, $0.40 cached
  input per million tokens; $16, $60 and $0.80 for prompts over 272,000 tokens),
  GPT-6.2 Sol (`gpt-6.2-sol`: $2, $10 and $0.10; $4, $15 and $0.20 over 272,000
  tokens) and Gemini 4 Neon (`gemini-4-neon`: $3, $15 and $0.15), which their
  providers' pricing pages listed by 2026-11-18. Usage on them used to count as
  missing. Batch, fast mode and ultrafast prices are not applied, as before.
  `PRICING_TABLE_AS_OF` moves to 2026-11-18, with evidence in
  `provider-contracts/model-pricing-2026-11-18.json`.
- Like Claude Fable 5.2 before 0.9.19, three more models were priced through a
  rule that did not name them, each at an older model's rates:
  - **Grok 4.x.** A `grok-4` prefix charged $3 input and $15 output per million
    tokens for every Grok 4 model. xAI prints $2 and $6 for `grok-4.5`,
    `grok-4.6` and `grok-4.7` and $1.25 and $2.50 for `grok-4.3` and the
    `grok-4.20` models, each doubling once a prompt reaches 200k tokens, with
    cached input at its own rate. `grok-build-0.1`, which counted as missing, is
    priced at $1 and $2.
  - **Kimi K3.1.** A `kimi-k3` prefix charged K3's $3 and $15 for
    `kimi-k3.1-pro` (published at $2 and $10) and `kimi-k3.1-pro-highspeed`
    (published at $4 and $20). Cache writes on the K3 series now use the
    published 1x input for 5 minutes and 2x for 1 hour; 5-minute writes on
    `kimi-k3` were charged 1.25x.
  - **`gpt-5.1-mini`, `gpt-5.2-codex-max`, `gpt-5.2-codex-mini`.** No OpenAI page
    lists these IDs, and two rules priced them anyway. They count as missing.
- Price Gemini 4 Carbon (`gemini-4-carbon`: $2 input, $10 output, $0.10 cached,
  doubling from 2026-12-01 as Gemini 4 Argon does) and Gemini 4 Hydrogen
  (`gemini-4-hydrogen`: $1.50, $7.50, $0.075). Both counted as missing.
- **A model version no rule names now counts as missing instead of taking its
  family's older price.** Every Claude rule names the versions it prices (with a
  dated snapshot), as the GPT rules already did; the Kimi, Grok and DeepSeek
  rules name exact IDs. `claude-fable-5-3` or `claude-opus-5-6`, when they exist,
  will show as missing until a review prices them. A missing price is visible; a
  wrong one is not. A new test builds the next versions of every priced model
  and fails if any rule prices one.
- A model ID that ends in the `[1m]` context suffix is priced as the model before
  the suffix, and a dated snapshot as the model it is a snapshot of.
  `claude-opus-5-5[1m]` and `claude-opus-5-5-<date>` used to miss the Claude Opus
  5.5 rule and take the Claude Opus 5 rates, 25% higher.
- These are API-equivalent estimates of local usage; provider-reported cost and
  invoices are unaffected. The rows above were read on 2026-11-15 and read
  again on 2026-11-18, with evidence in
  `provider-contracts/model-pricing-2026-11-15.json`; each carries the release
  date its provider gives, or says that none is published.
- Re-review the registered provider documentation pages, on 2026-11-22, and
  pin their current content. All nineteen pages were read against the copies
  reviewed on 2026-11-18; twelve had changed, in formatting, site navigation
  or models the estimator does not price. The first marker on each GPT-5.6
  model page now anchors in the page body instead of its title, so a change to
  OpenAI's navigation no longer opens three pricing alerts, and OpenAI's
  pricing page gains a marker on the GPT-6.2 Astra row, so a change to either
  GPT-6.2 standard row raises a pricing alert. GPT-5.6 Sol's promotion ends on
  2026-11-30, and its page is to be read again on 2026-12-01. Nothing the CLI
  prices or reports changes with this entry. The review is
  `docs/sources/provider-contract-review-2026-11-22.md`.
- Re-review all nineteen registered provider documentation pages on 2026-11-29
  for the coordinated 0.9.20 release (PR #175): pin Anthropic Enterprise
  Analytics scoped-key claims and omitted Chat/Cowork unified fields; rates,
  implemented endpoints and generated runtime states are unchanged.
- **Linked Git worktrees pair under their main repository name.** Running
  `workspace connect` inside a linked Git worktree now reports the main
  checkout's name as `displayName` while keeping the worktree's own
  `directoryRef`, matching `workspace push`'s project attribution.

## 0.9.19 (published on npm, 2026-11-18)

- **First push right after pairing.** Finishing `workspace connect <response-bundle>`
  now says that sharing consent is still to finish in the browser, and offers the
  first push in the same terminal. The question waits 10 minutes; answer yes only
  after the browser shows sharing is on. Reading the local facts and sending them
  remain separate choices. A yes given too early is refused by Workspace: the
  terminal says that sharing consent is not finished, nothing is stored, no batch
  is retained, and `workspace push` works once the browser step is done.
- **One push sends everything it previews.** A batch holds at most 256 facts, so a
  first push often had to be repeated, oldest days first, before recent days showed
  up. A manual `workspace push` now lists every changed fact in one preview, and one
  yes sends them all, batch after batch in the same command. Each later batch may
  hold only facts from that preview. If the command stops part-way, it says how many
  facts landed and how many wait.
- **A refused push no longer leaves a batch behind.** When Workspace answers 403 to a
  new batch's first send, it has stored nothing, so the batch is dropped instead of
  being retained as an unknown outcome. The resend of a retained batch is unchanged:
  it stays retained, because an earlier send may have stored it.
- **Optional daily upload.** `workspace push --schedule daily` adds an upload at 09:17
  local time, using a user launchd agent on macOS or a cron line where `crontab`
  exists. Setup requires explicit standing consent for this machine connection, keeps
  a private copy of the installed CLI so an npx cache eviction does not break the
  job, and never puts device credentials or facts in the schedule entry. Run setup
  again after replacing Node.js or updating aibill. Windows scheduling is not
  supported yet, a system with no `crontab` command cannot have one, and the command
  says so before asking anything. It also waits for the first push Workspace accepts
  from the machine. Manual pushes keep their preview. A scheduled run sends one
  batch of session facts, with a tier-only follow-up when Workspace first announces
  it takes subscription tier facts, and reads session logs from the same home
  directory that was paired and previewed. It stops on an incomplete source read or
  an expired connection.
- **A daily upload recovers from a lost answer, and stops itself when refused.** A
  scheduled run whose answer is lost (no network yet after a wake, a timeout, a
  server error) retains its batch, and the next run sends those identical bytes
  again, then goes on. A batch you approved in a terminal is never resent for you.
  If Workspace refuses the machine (disconnected in Settings, access removed), the
  run withdraws its own standing consent and logs the command that turns daily
  upload on again; no later run reads or sends anything until you do.
- **Daily upload can always be removed.** `workspace push --schedule none` withdraws
  the standing consent first, then removes the launchd agent or cron line, the
  retained CLI copy, the log and its directory, whatever the modes of those
  directories are. Your other cron lines are kept byte for byte: the crontab is read
  and written as bytes, so a line that is not UTF-8 or a missing final newline
  survives. `workspace disconnect` removes the schedule too, or prints the removal
  command. A setup that fails part-way takes
  back the launchd agent or cron line it wrote. A setup lock left by a closed
  terminal or a kill is named in the message and taken over once it is ten minutes
  old, instead of blocking setup and removal for good.
- **A daily upload that stopped running is visible.** `workspace status` shows the
  schedule's authorization and last run, and says `NOT RUNNING` with the command to
  set it up again when no run has been recorded for 48 hours (for example after a
  Node.js update, or on a system with no running cron service). It also reports
  what is actually installed: a job left without consent, or consent whose job is
  gone. Each run appends one line to `~/.aibill/workspace-sync/daily.log`, which
  keeps its newest part once it passes 256 KB.
- Workspace commands accept trailing display flags such as `--no-color` without
  rejecting the command. Unsupported `--sample` on a Workspace push still refuses
  before reading or sending real facts.
- `watch --sample` labels its illustrative output before the first dollar amount.
  `context --sample` and `--plan ... --sample` now explain that the combination is
  unsupported instead of silently ignoring it or reading real context.
- Workspace sharing documentation now includes per-session hashes, policy-based
  retention, the distinction between read expiry and physical deletion, and the
  limits of unkeyed directory references. No identity format, hosted retention
  policy, provider admission, local MCP package, or Codex plugin changes in this
  release. Hosted data delivery still depends on the Workspace connection and
  permissions; this release makes no measured latency claim.
- Price Claude Fable 5.2 and Claude Mythos 5.2 (`claude-fable-5-2`,
  `claude-mythos-5-2`) at the rates Anthropic published with their release on
  2026-11-09: $8 input and $40 output per million tokens, cache writes at $10
  (5 minutes) and $16 (1 hour), cache reads at $0.20. Both IDs used to fall
  through to the Claude Fable 5 rule, which priced them at $10 and $50 with cache
  reads at $1, so an estimate for a session on either model was 25% too high on
  input, output and cache writes and five times too high on cache reads. Claude
  Fable 5.1, Claude Mythos 5.1 and Claude Fable 5 keep the rows Anthropic still
  prints for them. Batch and fast mode prices are not applied, as before. These
  are API-equivalent estimates of local usage; provider-reported cost and
  invoices are unaffected. `PRICING_TABLE_AS_OF` moves to 2026-11-13, with
  evidence in `provider-contracts/model-pricing-2026-11-13.json`.
- Re-review the registered provider documentation pages, on 2026-11-18, and
  pin their current content, so the exact-ref provider gate that a release tag
  runs passes again. All nineteen pages were read against the copies reviewed
  on 2026-11-06; eighteen had changed. The markers on Anthropic's pricing page
  now name Claude Fable 5.2 and Claude Mythos 5.2, whose rates the entry above
  prices. OpenAI's pricing page now lists `gpt-6.2-astra` and `gpt-6.2-sol`,
  and Google's lists Gemini 4 Carbon, Hydrogen and Neon; usage on a model the
  estimator has no rule for counts as missing, never as another model's price.
  Nothing the CLI prices or reports changes with this entry. The review is
  `docs/sources/provider-contract-review-2026-11-18.md`.

## 0.9.18 (published on npm, 2026-11-08)

- Count a Claude Code response once when it sits in more than one session
  file. Forking or handing off a conversation copies its earlier responses
  into a new session file, sometimes in another folder, under a new session id
  with the same request id, usage and timestamp. Earlier versions removed
  copies only within one session, so those tokens counted twice: once in the
  original and once in the fork, in the spend report, over MCP and in the
  Workspace push. Now, within one read, a response seen in several session
  files counts once, under the original session: the copy outside a sub-agent
  transcript, else the earliest, else the one in the transcript that started
  earlier (a fork's file opens at fork time, after every response it copied),
  else the lower session id, so the choice is the same on every run and in
  every reader. The fact it lands in keeps its day, model, project and folder;
  only the copies' counts go. A copy whose usage differs is not the same
  response and stays; a copy with no usage at all beside one that has usage
  (Claude Code writes such a zeroed copy after a response's final line) is a
  copy and goes. Gemini CLI responses are grouped by the same rule. Codex is
  unchanged: a fork's inherited history was already set aside.
  - A machine whose earlier push counted a forked copy sends the corrected,
    smaller fact on its next push, as a revision of the same fact; nothing
    refuses or re-keys it. Days outside the 30-day window are not read again,
    so facts sent for them do not heal.
  - The local financial and qualitative caches re-read Claude Code transcripts
    once after this update (the cached calls now carry when their transcript
    started), as does the `guard` tally cache.

## 0.9.17 (published on npm, 2026-11-07)

- One `workspace push` now gets this machine's subscription tier to the
  Workspace. This replaces the 0.9.16 behaviour in which the first push after
  the Workspace's announcement carried no tier and the next one did, and in
  which plan facts never travelled without session facts: a second push the same
  day had nothing eligible to send, so the tier could wait a day or never arrive.
  - The ACCEPT that first announces `agentPlanFacts=1` is followed, in the same
    command, by a second preview of the tier facts alone; they go as their own
    batch on yes. Declining sends and retains nothing, and the next push offers
    them again.
  - With the capability known and no changed session facts, a push sends the tier
    alone only if it was never accepted, it changed, or it was last accepted more
    than 14 days ago, inside the device policy's retention. Otherwise the existing
    "No changed eligible local session facts" message stands. Tier facts still ride
    beside session facts when session facts changed.
  - `~/.aibill/workspace-device.json` gains an optional `agentPlansAccepted` key
    (per agent: `tier`, `tierRaw`, `sentAt`, no other data), written only on an
    ACCEPT. Files without it read as before. 0.9.15 refuses a file this CLI has written
    an accepted push to, because it knows neither that key nor `capabilities`, as it
    refuses any unknown key. So stay on `aibill@latest` from the first accepted push on.
  - A refused tier-only batch never strands a machine. On a 409 with any reason it
    is dropped rather than retained, the stored capability goes false until a later
    ACCEPT announces it (a refusal as `expired` leaves it, as below), one line says the
    tier facts were not accepted, and session pushes continue. Any drop moves the local sequence past the batch, because the
    Workspace may hold it; the Workspace admits the gap when it does not. A lost reply
    still retains the exact envelope, and a retained envelope is never rebuilt: yes
    resends it identically, while no, no answer, or `AIBILL_NO_PLAN_TIER` drops it, so
    session facts never wait on a yes. A batch that holds session facts and is refused
    as `invalid`, `conflict` or `stale`, or whose reply was lost, stays retained, as before.
  - A Claude Team or Enterprise seat's tier (`oauthAccount.organizationType`) is now
    held on the machine rather than sent: the Workspace does not accept that source
    yet, and beside session facts its refusal would have retained the batch and
    halted that machine's pushes. The other agent's tier on that machine still goes.
  - When a tier the Workspace accepted has nothing on the machine to replace it,
    because the seat moved to Team or Enterprise, the agent signed out, or it moved to
    an API key, each push that reads the sign-in files prints one line naming the
    agent, that tier and when it was accepted. The Workspace hears nothing new, and a
    seat plan set from that tier stays until the owner changes it.
  - `AIBILL_NO_PLAN_TIER=1` also suppresses the follow-up and tier-only batches, and
    a machine whose Workspace has not announced the capability still reads no sign-in
    file. `workspace status` shows when each agent's tier was last reported: the agent,
    the tier id and the time. The seven fields and what is never read into them are
    unchanged. No batch is built at or past the grant's end, where the Workspace gives
    no refusal to drop it on. The opt-out withdraws nothing. For a tier the Workspace
    already accepted:
    Workspace reads it until that fact's retention ends or this machine disconnects; neither deletes the stored row or moves a seat plan set from it.
    That seat plan stays until the owner changes it.
  - A push with nothing to send, to a Workspace that has not announced the capability,
    adds one line, and reads no sign-in file to say it:
    `Subscription tier: off until an accepted push announces it, so no sign-in file was read and none was sent. If this machine reports one Workspace accepts, it is offered right after that push, which needs session facts from a UTC day that has closed.`
    No file was read, so it promises no tier: a Claude Team seat with no Codex, or an API
    key for both agents, reports none that Workspace accepts.
  - The accepted line counts session facts only and names the tier in words, and the
    preview says the tier goes as seven fields, not two. A batch with one session fact
    and two tiers used to print `accepted 3 local session facts`.
  - `workspace status` says a Claude Team or Enterprise seat does not report its tier
    yet while no Claude tier has been reported, and reads no sign-in file to say it.
  - This needs the Workspace release that accepts tier-only envelopes. Against one
    that does not, the batch is refused as `invalid` and dropped as above, and each
    session push repeats the second preview and the refusal line. No push halts.

- A push that stops now says why. What a log line, a clock, a lost reply or a killed process
  can do no longer ends at `Workspace operation stopped safely`, which stays for a pairing
  file or private directory this CLI cannot read or write.
  - A batch with session facts that Workspace refuses as `expired` is dropped instead of
    retained for good. That refusal is decided after Workspace's replay lookup, so it
    means Workspace does not hold the batch. The way there was ordinary: a dropped
    connection or a closed laptop, then a resend more than 10 minutes after signing.
    Before this, every later push stopped at `A retained batch was refused` and no
    command resolved it. The local sequence moves past the batch, the fact ledger does
    not move, and the next push rebuilds the same session facts into a new batch with a
    new preview and a new yes. Nothing is resent in the same command, and nothing goes
    without consent. A machine an earlier CLI already stopped this way recovers on its
    next push. `invalid`, `conflict` and `stale` stay as they were, and a batch that did
    land, its reply lost, still replays its receipt however late it is resent.
  - What a dropped batch held for days that have left the 30-day window a push reads cannot
    be rebuilt. The line says where the window starts and that this stays out of Workspace,
    and it promises a rebuild only of the rest. A batch an earlier CLI retained says the same.
  - A machine whose clock is more than 2 minutes ahead of Workspace's, or more than 10
    minutes behind it, gets that refusal on a first send. A batch refused under 10
    minutes after it was signed, by this machine's clock, says this machine's clock looks
    ahead of Workspace's, or more than 10 minutes behind it, and to check it. It does not loop.
  - Past the connection's end, `workspace push` stops with exit 1, reads no session facts,
    sends nothing, resends no retained batch, and says what to run:
    `npx aibill@latest workspace disconnect`, then `npx aibill@latest workspace connect`.
    It used to print `No changed eligible local session facts to push.` and exit 0, or
    build a batch that could only come back unknown. `workspace status` shows when the
    connection ends and, past that, says it ended. Nothing renews a connection, and the
    new one starts no earlier than the UTC day after the disconnect. The stop, status and
    the disconnect's own question all say what that disconnect costs: it takes this
    machine's accepted session facts out of Workspace's projects and receipts, and those
    days' shares move to unattributed cost.
  - A command that is killed no longer stops every later one. A closed terminal or a
    dropped SSH session left `~/.aibill/.workspace-device.lock` behind, and every push and
    every disconnect then printed the general stop, with nothing naming the file. The lock
    now names its process, and the next command takes over a lock whose process is gone.
    When it cannot tell, it says another command holds that file or one was killed and left
    it, and to delete it if none is running. `workspace status` says so too. What the killed
    command left in the pairing file is safe: a batch on its way is retained as uncertain.
  - A heavy machine gets its preview. A batch was cut by count and could then pass the byte
    bound, which stopped every push with the general words and nothing sent, for as long
    as the history stayed that large. A batch is now cut by bytes too, its preview says when
    it holds only part of the changed facts, the accepted line says how many wait, and the
    next preview carries them. It is cut between days, oldest first, by count as well as by
    bytes. Workspace reads what it holds of a day as that day, with nothing to mark a part,
    so a cut in hash order left most days short until someone ran the next push, while
    Workspace called them complete. The days that wait are now absent, not short. A day
    with more changed facts than its batch can carry goes in part, and the preview and the
    accepted line name it.
  - One fact over its 1,024 session identities, and any call with no usable day or identity,
    still stop a push, and nothing is sent. Each now says so in its own line: the day and the
    count, or the calls per reason, and how long it lasts. The line written for those calls
    could not be reached before, because the general stop came first.
  - A push Workspace answers with 403 stays an unknown outcome with its batch retained, and
    now also points at Settings → Machines: finish the sharing consent if it asks, and if it
    shows this machine disconnected or expired, run the disconnect and connect again.
  - A batch of tier facts alone refused as `expired` keeps the announced capability, since
    that refusal says nothing about what Workspace accepts, and the next push offers the tier
    again. If it was signed under 10 minutes ago the line also says to check the clock.
  - A project name that is not well formed goes as no name, as a name with control
    characters already did. Only a hand-made log can hold one, and a batch with it came
    back unknown on every retry, because the Workspace's database cannot store it.
  - Where this CLI tells a person what to type for a Workspace command, it says
    `npx aibill@latest`: the help, the pairing lines and the recovery lines. A stale npx
    cache meets a state file it cannot read.
  - A state file refused because it carries keys this version does not know now says a
    newer aibill wrote it, to run `npx aibill@latest`, and that nothing was changed. The
    refusal itself is unchanged and nothing is reset. Versions already published keep
    their general words.

- One folder's day goes out under one name, so a second push can no longer count it twice.
  A fact's key holds its name and Workspace keeps every key it accepts, so a second name is
  a second row beside the first, and Workspace counted those sessions twice, in its token
  counts and in how a seat's cost splits. Two things could send one:
  - A day counted as already sent under folder names once any of its facts was in the
    ledger, and a repository's root folder, or a folder with no checkout, has the same key
    under either name. So after the first push of such a day, the next push sent each
    sub-folder and worktree of that day again under its own name. 0.9.15 does this.
  - A folder whose checkout had changed by the next push: a linked worktree removed after
    merge, a repository removed, moved or renamed, a sub-folder that became its own checkout.

  A fact that has gone out now keeps the name it went out under, and a folder new to a day
  names its repository whatever the day's other folders went out under.
  `~/.aibill/workspace-device.json` gains an optional `factNames` key: per hashed folder,
  the names its facts went out under, no other data, and it is never sent. 0.9.15 refuses a
  file that holds it, as it refuses any unknown key. A folder with no checkout left to find
  keeps the name it last went out under on its later days.

  A ledger an earlier version wrote holds keys and no names, so each name the folder could
  have gone out under is tried against it: its own, its repository's, those of the folders
  above it, and those used elsewhere on this machine. A name found is kept from the next
  batch on. One case is out of reach: a linked worktree outside its repository, removed or
  repointed at a renamed repository before this version's first batch, with the old name
  nowhere else on the machine, goes once more under another name. Rows already in Workspace
  stay: no CLI can remove one.

  So make the next push on a machine 0.9.15 pushed from with this version, never with
  0.9.15: by the first case above, 0.9.15 can send the days its last push sent again, each
  worktree and sub-folder under its own name, and its push after that can do the same to the
  days that push sent. After this version's first accepted push the state file holds keys
  0.9.15 does not know, and 0.9.15 refuses it, changing nothing.

- The push preview's "Missing token components" line counts the batch it shows, the one a
  yes sends. It counted every fact the 30 days formed, including facts Workspace already
  holds unchanged and facts waiting for a later batch, and it said 0 for a retained batch
  shown again whatever that batch held. It now reads "Missing token components in this
  batch". What is sent is unchanged.

- Give every Anthropic cost row its own id. Rows that differ only by service
  tier, context window or region used to share an id, which left the provider
  total right but dropped all of them from the activity snapshot and marked it
  partial. A row at the documented defaults keeps the id it always had.
- Read the date Anthropic documents on Claude Code usage rows
  (`2025-08-08T00:00:00Z`). The reader only built a timestamp from a date-only
  value, so a row in the documented form with a model in it stopped
  `sync-provider --provider anthropic` with "Invalid time value" and lost the
  whole sync, cost report included. A row whose date cannot be read is now left
  out and the fetch is marked partial. Not confirmed against a live response.
- Give every Claude Code usage row its own id. Rows for one actor, model and day
  that differ by `is_remote`, terminal, customer or subscription used to share an
  id and were all dropped from the activity snapshot.
- Accept `is_remote` and `tool_actions` under any tool name on Claude Code usage
  rows, which Anthropic documents, so they no longer show up as response drift
  notes. A new field under a tool still does.

- Codex sessions that Codex compressed are read. Codex compresses a session it has not
  written to for 7 days into a `.jsonl.zst` file, and aibill skipped those files without a
  word: in `workspace push`, in the free report and in MCP. On a machine that has used Codex
  for a while that is most of its history.
  - In `workspace push`, a day could go out short. A session compressed between two pushes
    dropped out of its day, and the next push sent that day again without it, replacing the
    fuller count Workspace held. Now the day keeps every session. A day an earlier version
    sent short heals on the next push while it is inside the 30-day window a push reads; a day
    that has already left that window stays short in Workspace, because no push reads it again.
  - A push reads a compressed file only when its session could hold an event inside the
    window: Codex gives a compressed file its session's last write time, and a session writes
    nothing after that. On one machine that was 64 of 1,348 compressed files.
  - A plain file wins over a compressed copy of the same session, so one session never counts
    twice while Codex is replacing one with the other. A compressed file that is cut short,
    has anything after its end, or is not zstd at all is reported as unreadable, never read as
    a shorter session.
  - Reading them needs Node.js 22.15 or later (23.8 or later on Node.js 23). On an older
    Node.js these commands stop with one line that says how many compressed sessions in their
    window they could not read and which Node.js reads them, instead of showing or sending a
    total without them: `workspace push`, the receipt and `--full`, `report`, `report-card`,
    `improve`, `apply`, `verify inspect`, `verify start` and `watch`. `init` and
    `doctor --sources` print the same line beside what they read, and the 30-day amount `init`
    prints leaves those sessions out. `glance` and the status line do not stop; what they show
    from before the last 7 days leaves those sessions out.
  - A window that holds a long compressed session reads all of it. On one machine, while two
    sessions that decode to 2.4 GB were inside the 30 days, every push took 12 to 23 seconds
    instead of about 1.5, and the first receipt or report 12 to 38 seconds; the receipt and
    the report keep what they read in a cache, so their later runs took under a second. The
    first `aibill doctor`, `aibill doctor --sources` or `aibill watch` after upgrading reads
    every compressed session once, which took 39 seconds on a machine with 1,348 of them.
  - MCP gets this only when it is rebuilt on this version of the core library.

- Each Codex event goes under the folder its turn ran in, as Claude Code's already do. A Codex
  thread that started in the home folder and moved to a project used to count wholly as the
  home folder, which has no name in Workspace.
  - Where an earlier version already sent a Codex day, model and folder under a name this
    version can find, every event it would have filed there stays there, so that fact does not
    move, shrink or count twice. Every other Codex event goes under the folder its turn ran in,
    on a day already sent as on a new one. A folder 0.9.15 sent under its repository's name
    whose checkout is gone, such as a removed linked worktree outside the repository, may not
    be found: its day then goes out again under the folder's own name and counts twice, as it
    does when 0.9.15 itself pushes again.
  - `~/.aibill/workspace-device.json` gains an optional `codexKeptPlaces` key: the first and
    last day this version has placed Codex events on, and hashes of the folders on those days
    that an earlier version sent. A day is decided once, by the first push that reads it,
    against what earlier versions sent for it, so a clock set wrong on one push cannot move a
    sent fact on a later one. It stays on this machine and is never sent. 0.9.15 refuses a file
    that holds it, as it refuses `factNames`.

- Price GPT-5.6 Sol (`gpt-5.6-sol`) by the UTC day of each call. OpenAI now
  says Sol's promotional pricing is available until November 30, 2026; it used
  to say at least through November 21. Usage through 2026-11-30 keeps $4 input,
  $0.40 cached input and $20 output per million tokens ($8, $0.80 and $30 for
  prompts over 272,000 tokens). From 2026-12-01 it is estimated at $5, $0.50
  and $30 ($10, $1 and $45 over 272,000 tokens), about 27% more on a
  cache-heavy Codex day. OpenAI has not published the rate that follows the
  promotion: these are the rates it listed before the promotion, which match
  the 20% input and 33% output reductions it describes, and they will be
  re-checked by December 1 and replaced if it says otherwise. These are
  API-equivalent estimates of local usage; provider-reported cost is unaffected.
  As with Gemini 4 Argon and Gemini 2.5 Pro, the estimator never prices
  `gpt-5.6-sol` without a usage date. Codex calls always carry one, their last
  activity, and a report prices a session as one slice at that date, so a session
  still active on December 1 takes the later rates whole, including one resumed
  that day with weeks of November tokens. `PRICING_TABLE_AS_OF` moves to
  2026-11-06, with evidence in `provider-contracts/model-pricing-2026-11-06.json`.
- Price the dated IDs of Claude Opus 4 and 4.1 (`claude-opus-4-20250514`,
  `claude-opus-4-1-20250805`) at their published $15 input and $75 output per
  million tokens, as their aliases already were. Older transcripts carrying
  those IDs used to count as missing.
- Correct the OpenAI rows of the price table against OpenAI's pricing page of
  2026-11-07, compared row by row. `gpt-5-pro` and `gpt-5.2-pro`, with their dated
  snapshots, were priced through the `gpt-5` and `gpt-5.2` rules at 1/12 of their
  published rates; they now use $15 input and $120 output, and $21 and $168, per
  million tokens. Cached input moves from the 0.1x default to the published rate
  on `gpt-4o` ($1.25, 5x), `gpt-4o-mini` ($0.075, 5x), `gpt-4.1-mini` ($0.10,
  2.5x) and `o3` ($0.50, 2.5x). Five published models that counted as missing now
  price: `gpt-6.1-terra` ($1 input, $5 output, $0.05 cached; $2, $7.50 and $0.10
  for prompts over 272,000 tokens), `gpt-5.1` ($1.25, $10, $0.125), `gpt-5.5-pro`
  and `gpt-5.4-pro` ($30 and $180; $60 and $270 over 272,000 tokens) and `o3-pro`
  ($20 and $80). OpenAI's table prints a dash for cached input on `gpt-5-pro`,
  `gpt-5.2-pro`, `gpt-5.4-pro` and `o3-pro`, so usage that reports cached tokens
  on them counts as missing rather than take a rate nobody published. `gpt-5.5-pro`
  prints the dash too, but its page says it offers no cached input discount, so
  its cached tokens cost its input rate. These are API-equivalent estimates of
  local usage; provider-reported cost and invoices are unaffected.
  `PRICING_TABLE_AS_OF` moves to 2026-11-07, with evidence in
  `provider-contracts/model-pricing-2026-11-07.json`.
- Check the same rules against every model page OpenAI lists, not only the two
  standard tables. `gpt-5.1-codex-mini` now uses its published $0.25 input, $2
  output and $0.025 cached; a prefix priced it 5x high. Cached input moves to the
  published rate on `gpt-4.1-nano` ($0.025) and `o4-mini` ($0.275), 2.5x. Rules
  that were prefixes now name their IDs, so these count as missing rather than
  take a rate their pages contradict or do not print: the realtime, audio, search,
  transcribe and speech variants of `gpt-4o` and `gpt-4o-mini`,
  `o4-mini-deep-research`, `gpt-5-codex-mini` and any other `gpt-5-` variant no page
  prices, and `gpt-4o-2024-05-13`, a shut-down snapshot with rates of its own.

- Re-review the registered provider documentation pages, on 2026-11-06, and
  pin their current content, so the exact-ref provider gate that a release tag
  runs passes again; the gate on `v0.9.16` failed because pages had moved since
  the 2026-11-04 pins. All fifteen registered pages were fetched and read
  against the copies reviewed on 2026-11-04 before any fingerprint moved, and
  four pages join the registry, which now holds nineteen. Every contract stays
  `current`, and nothing the CLI prices or reports changes with this entry. The
  review is `docs/sources/provider-contract-review-2026-11-06.md`.
- Fix the core test that sweeps a temp file a crash left in the project index
  cache. The sweep keeps a temp file whose modification time is not older than
  its grace cutoff, and a file the test wrote in the same millisecond as the
  sweep read its clock counted as not older, so the test failed now and then.
  The test now back-dates the file; the sweep itself is unchanged.

## 0.9.16 (tagged 2026-11-05, never published)

Tag `v0.9.16` was placed on 2026-11-05 and is never published. Its exact-ref
provider gate failed: provider documentation pages had moved since the
2026-11-04 pins its tree carries, so the gate cannot pass at that ref. Its
`workspace push` would also have halted on a machine with a Claude Team or
Enterprise seat: the tier it read from `oauthAccount.organizationType` is one
the Workspace does not accept yet, and beside session facts that refusal
retained the batch. The tag stays where it is. Everything below ships in
0.9.17, with the entries above.

- Fix the qualitative reader's undercount of tool invocations on streamed
  Claude Code transcripts (2.1.221 onwards). Claude Code writes an assistant
  message on several lines, one content block per line, so no single line
  carries every `tool_use` block; the reader kept one line per message and
  counted its blocks only. A message now counts once, from the line carrying
  its final state (the selection the financial reader uses since #121, now
  shared in `claudeResponseLines.ts`), with the union of the `tool_use`
  blocks over all of its lines. Context Health's tool counts, file reads and
  repeated reads, Glance's activity tool counts and the session vitals follow.
  A response copied into several transcripts of one session (a sub-agent
  transcript opens with the parent turn it was forked from; a copied or
  resumed session repeats its history) counts once, in the originating
  transcript, with the blocks every copy saw. `localAgentQualitativeParserVersion`
  is 8 so cached evidence is recomputed. On one machine the tool invocation
  count rose about 5x; single-line messages are unchanged.
- Add `aibill guard`: a committed per-repository policy for coding agents,
  enforced where Claude Code runs. `.aibill/policy.json` (version 1) declares
  allowed and denied models, a daily budget per UTC day in tokens (every
  component; a busy repository measures hundreds of millions, mostly cache
  reads), output tokens and sessions, the message shown when blocked, whether
  to hook every tool call as well as every prompt (`perToolCall`, off by
  default), and a Codex model that is reported only. `guard install` merges
  `availableModels` and one command hook on `UserPromptSubmit` (plus
  `PreToolUse` when opted in) into the checkout's `.claude/settings.json`,
  keeping every other key and the place of a group a developer moved, and
  writes the `.aibill/guard-hook.mjs` launcher the hook runs; a linked
  worktree gets its own copy while the policy stays in the main checkout.
  Rerunning changes nothing and `--uninstall` removes exactly what was added.
  `--managed` prints the same policy as a managed-settings document, the only
  scope where `deniedModels` applies. `guard check`, the hook, reads today's
  usage for the repository from the local transcripts (a linked worktree
  counts toward its main checkout) and exits 2 with the policy message and the
  figure when a budget is spent; it never blocks a developer on uncertain or
  stale data: a missing or invalid policy, unreadable transcripts, hook input
  it could not read (the sessions rule then waits; token rules still apply),
  or an index still catching up exit 0 with one warning, and a transcript
  rewritten in place is read again from the start. The current session is
  never counted against itself however large the prompt or tool input in the
  hook's stdin. A warm run reads only the bytes transcripts gained since the
  last run, and a run whose verdict cannot have changed exits before loading
  the evidence engine (about 0.05 s, 0.1 s on a recompute, up to about a
  second the first time of the day). The launcher runs the `ai-spend-agent`
  the checkout declares, else a global install found through the npm prefix
  (`npm_config_prefix`, `~/.npmrc`), Volta, the running Node's prefix or
  `%APPDATA%\npm`, including `npm i -g aibill`, and names the roots it tried
  when none is found. `guard status` prints the policy in force, today's
  figures, what is installed where, which `ai-spend-agent` the hook would run
  and whether managed settings override, never a person. Core gains the
  policy schema and an incremental transcript tally that keeps the same lines
  as the whole-file reader.
- `workspace push` sends one subscription-tier fact per agent signed in on the
  machine beside the day's session facts, so Workspace can cost Claude Code
  and Codex sessions at the plan that ran them instead of a tier the owner
  types by hand. The fact is `{ kind: "agent_plan", agent, tier, tierRaw,
  source, observedAt, activeUntil }`: the agent, a normalized tier id
  (`claude_pro`, `claude_max_5x`, `claude_max_20x`, `claude_team`,
  `claude_enterprise`, `chatgpt_plus`, `chatgpt_pro`, `chatgpt_business`,
  `chatgpt_enterprise`, or `unknown` with the raw string kept), the raw tier
  string, where it was read (`~/.claude.json` →
  `oauthAccount.organizationRateLimitTier`, or `oauthAccount.organizationType`
  when that names a Team or Enterprise organization rather than a consumer
  plan; the `chatgpt_plan_type` claim of the id token in `~/.codex/auth.json`,
  whose payload is decoded locally without verification or network), when,
  and the UTC day the subscription runs to when Codex records one. No token,
  email, name, account id, organization name or uuid is read into the fact,
  cached or sent; a missing or unreadable file, a malformed token or an
  unexpected shape yields no fact and no error, and an API-key Codex sign-in
  has no tier. The fact is sent only once the Workspace has announced, on an
  accepted push, that it accepts it (the `x-tilden-push-capabilities`
  response header, `agentPlanFacts=1`, kept in the private pairing state; the
  receipt body stays the strict shape 0.9.15 checks), so the first push after
  that upgrade carries none and the next one does; `workspace status` shows
  which. The
  push preview names the tiers included; plan facts never travel without
  session facts and are not counted against the retained fact keys.
  `AIBILL_NO_PLAN_TIER=1` leaves them out of every new batch; a retained
  batch is never rebuilt and is resent exactly as signed, tier facts
  included, so the opt-out applies from the next new batch. Core gains
  `readAgentPlanFacts`, the
  tier normalizers and two gated synthetic fixtures (`claude-code-plan-v1`,
  `codex-plan-v1`); the Codex fixture keeps its synthetic id token as decoded
  parts that tests assemble, so no token-shaped string is committed, and the
  fixture check pins those parts claim by claim.

## 0.9.15 (published on npm)

- Treat two copies of one Claude Code response that carry the same evidence
  as one call. A sub-agent transcript opens with the parent turn it was forked
  from, written seconds later; earlier versions compared timestamps too and
  marked the pair `conflicting-local-evidence`, and that one pair made
  `workspace push` refuse to send anything. The copy from the originating
  transcript is kept, then the earliest. Copies whose evidence differs still
  fail closed.
- Read `usage.iterations` on a Claude Code message that took several API
  requests (a model fallback after a failed attempt). The top-level counts
  describe the served request while the top-level cache-write split can sum
  every attempt, so earlier versions marked the line `unsupported_token_shape`
  and `workspace push` represented it as unknown tokens. The served request's
  own split is read instead, and the line prices as that request. A line whose
  top level does not match its served request stays unsupported.
- `workspace push` names a day's session facts after the repository instead of
  the session folder: the checkout that holds the folder, or the main checkout
  for a linked worktree, found from `.git` without running git. Worktrees,
  sub-folders and clones of one repository therefore land in one Workspace
  project. Only days this machine has never sent change; a day already sent
  keeps its folder names, because the server keys facts on the name and never
  deletes, so a renamed day would sit beside the old one. Folders outside any
  checkout, the home directory and unknown paths keep the folder name. This release
  did not keep that promise for every folder: see "One folder's day goes out under one
  name" in the release after it.
- Count a streamed Claude Code message once, from the line that carries its
  final state. Claude Code 2.1.221–2.1.295 writes an assistant message several
  times while streaming: a placeholder first (2–3 output tokens), the final
  counts later, sometimes a zeroed copy after that. Earlier versions kept the
  first line, which undercounted output tokens by about 30% on those
  transcripts and could make a forked parent turn look like a conflict. The
  line carrying the final state is kept: the one with `iterations` or a stop
  reason and the largest output count; ties keep the first. Tool-use and file
  evidence and the call's timestamp come from that line too, so a message
  streamed across UTC midnight counts on its completion day. The reader's
  cache versions are bumped so files indexed by earlier versions are read
  again.
- Price Gemini 2.5 Pro (`gemini-2.5-pro`) by the UTC day of each call. Google
  has deprecated the model: from 2026-12-01 every request to it is routed to
  Gemini 3.8 Flash and billed at that model's rates, $0.75 input, $3.75 output
  (thinking included) and $0.075 cached input per million tokens with no
  prompt-size tier, and from 2027-01-01 those rates double to $1.50, $7.50 and
  $0.15. Usage through 2026-11-30 keeps the published $1.25 / $10 / $0.125
  rates and the over-200,000-token request tier ($2.50 / $15 / $0.25). As with
  Gemini 4 Argon, a model with a dated price change is never priced without a
  usage date, so a Gemini session record with no timestamp is now unpriced
  instead of estimated at the old rate. Evidence:
  `provider-contracts/model-pricing-2026-11-04.json`, taken from the pricing
  page's new home at aistudio.google.com.

## 0.9.14 (published on npm)

The CLI email ask now offers team access. The during-scan ask reads "Want
this for your whole team? Request access to Tilden:", and its scope line
promises team access news and product updates; it no longer says product
updates only. New captures use the refs `cli-team-receipt` (during-scan ask)
and `cli-team-signup[-<tag>]` (`npx aibill signup <email> [--ref <tag>]`).
Signups from earlier versions (`cli-receipt`, `cli-signup*`) keep their
original product-updates promise. The sample, receipt, `init` and statusline
pointers now read "team access". The payload is still exactly `{email, ref}`,
and the consent flow, ask frequency and decline handling are unchanged.
Requesting access does not grant immediate Workspace access. The retired
launch-week headline is removed.

- Scope this repository to the free CLI, shared libraries, and Glance. Website,
  email delivery groundwork, MCP server, plugins, and company roadmap sources
  are no longer maintained here. Earlier entries describe their release-time scope.
- Keep four npm packages in build and packed-install checks; retain CLI canary
  coverage without hosted-service probes.
- Accept OpenAI Costs and Usage result fields that earlier versions did not
  recognize: `api_source` on both, `quantity_unit` on Costs, and
  `input_cache_write_30m_tokens` and `input_cache_write_12h_tokens` on Usage.
  The 30-minute count may be absent or null on older rows. Earlier versions
  logged these fields as response drift, so `npx aibill doctor --sources`
  showed OpenAI validation coverage as failed and the report listed them under
  Response drift. Billed amounts and coverage were unchanged. Re-run
  `sync-provider` to clear the recorded drift.
- Check OpenAI's 30-minute and 12-hour cache-write counts against
  `input_cache_write_tokens`, which OpenAI's API reference now defines as the
  total across both retention periods. Each usage record's cache-write tokens
  stay that reported total, and the parts are never added to it. If the parts
  exceed the total or either one is invalid, the sync is partial and the record
  carries no cache-write count instead of a guessed one. This is token evidence
  only; no dollar figure reads it.
- Price Claude Haiku 5.5 (`claude-haiku-5-5` and dated IDs) at Anthropic's
  published rates per million tokens: $0.10 input, $0.50 output, $0.125 and
  $0.20 for 5-minute and 1-hour cache writes, and $0.01 for cache reads. A
  request whose prompt is over 100,000 tokens, counting cache reads and
  writes, pays $0.50, $2.50, $0.625, $1 and $0.05 for the whole request.
  Haiku 5.5 usage was previously unpriced and excluded from totals; it now
  adds an API-equivalent estimate. No other model's estimate changes.
- Price Gemini 4 Argon (`gemini-4-argon`) at Google's published paid-tier
  rates per million tokens, by the UTC day of each call: $2 input, $10 output
  (thinking included) and $0.10 cached input through 2026-11-30, then $4, $20
  and $0.20 from 2026-12-01. Argon usage was previously unpriced and excluded
  from totals. Usage keeps the rate in force on its day, and a model with a
  dated price change is never priced without a usage date.
- Accept Anthropic's documented `speed` field ("standard" or "fast") on cost
  report results. Earlier versions would log it as response drift and mark the
  Anthropic source incomplete. Standard-speed rows keep their record ids;
  fast-mode rows get their own, so they never merge with standard rows.

## 0.9.13 (published on npm)

Corrects Sonnet 5.5 cache-read API-equivalent estimates from $0.20 to $0.10
per million tokens. Versions through 0.9.12 used the broader Sonnet 5 rate,
overstating this component by 2×; this does not mean the entire estimate was
doubled. Exact and dated Sonnet 5.5 identifiers now use the corrected rate.
Input, output, cache-write rates, and provider-reported spending are unchanged.
These are API-equivalent estimates, not subscription charges or invoices.

## 0.9.12 (published on npm)

Corrects the Opus 5.5 estimates shipped in 0.9.11: input and output were
25% too high, and cache reads were 2.5 times the published rate. Opus 5
keeps its own rates. Adds exact GPT-6 Astra, GPT-6 Sol, GPT-6.1 Sol and
GPT-6 Luna standard API prices, including the full-request tier above
272,000 prompt tokens. These are API-equivalent estimates, not bills.

Receipts distinguish usage with no published model price from absent usage,
show excluded record counts beside totals, and retain unknown models as unpriced.

## 0.9.11 (published on npm)

`workspace disconnect --retry` recovers an uncertain disconnect after fresh
confirmation. It sends the identical retained signed request once, with the
same request ID and grant. If the grant was already revoked, Tilden returns
that outcome. Uploads stay blocked and local keys stay in place until a
matching receipt confirms revocation. Disconnect never retries automatically.

## 0.9.10 (2026-09-21)

Workspace pushes now report source-specific diagnostic counts without exposing
paths or transcript contents. The Workspace reader can recover bounded JSON
records containing literal control characters or split strings, and limits
facts and dated diagnostics to the requested closed-day interval. Other local
readers keep their existing behavior.

Identifiable local records with incomplete token evidence now upload explicit
unknown token components instead of blocking all known session activity.
Unrecoverable records, missing identities or endpoints, and conflicting or
nonchronological evidence still stop the upload. Machine activity remains
separate from provider-reported tokens and billed costs.

## 0.9.9 (2026-09-20)

Machine setup now distinguishes a new public request from a retained one and
shows a short request ID to match against the Workspace review. Run
`workspace connect --restart` to explicitly replace an unused request in one
step. Connected machines and exchanges with uncertain outcomes cannot be
reset this way. Status reports unfinished pairing, and declining disconnect
returns a failure exit code so chained commands do not silently reuse a key.

## 0.9.8 (2026-09-20)

Adds opt-in Workspace machine commands: `workspace connect`, `workspace
status`, `workspace push`, and `workspace disconnect`. The `aibill` alias
and `ai-spend-agent` expose the same commands. Pairing exchanges a public
request with the signed Workspace page; uploads require a separate browser
scope confirmation and an explicit preview of the outgoing facts. Status
reports retained local pairing state without claiming current server authority.

Machine facts contain closed-day token components and hashed session and
directory identities. Prompts, file contents, raw session IDs, paths and
monetary amounts are excluded. Missing components stay unknown. These
machine-reported counts remain separate from provider-reported usage and cost.
An uncertain push retains its exact signed batch for explicit retry; it does
not replace the nonce or create a second batch.

Codex daily facts use cumulative-counter differences at each event rather
than assigning a session's lifetime total to its final day. Incomplete source
reads block a push; excluded calls and missing token components are disclosed
before upload. Claude cache-write totals plus one duration
split now determine the other duration without counting the total twice;
inconsistent splits are refused and underdetermined components stay partial.

The five public packages and their internal dependencies share this release
version. Publication and Workspace machine enablement are separate steps.

## 0.9.7 — 2026-08-27

Your recommendations now quote the evidence they were built from, and the
guard that protects those recommendations stopped eating them.

### The context recommendation tells you what it saw

Before this release, every ranked context finding carried the same sentence.
A fan-out across six projects differed only in a rounded dollar, so there
was no way to tell which project to open first. Worse, the sentence quoted
the TRIGGER — "at least 100k summed input/cache tokens" — while the median
day it was describing was 13x to 153x larger, and it told you to inspect
"measured instruction-file size", a step aibill does not perform.

It now says what was actually observed, using values it already had:

> agent-finops — median day carried 116.3M input+cache tokens against
> 224.0K output (519:1). Heaviest day 2026-08-19 carried 511.6M, 4.4x the
> median day; dates are each session's last activity. That project holds
> 76% of the flagged claude-code value observed in this window (rank 1 of 8
> flagged projects). 2 models ran there: claude-opus-4-8, claude-sonnet-4-6.
> Inspect the sessions behind 2026-08-19 before proposing one reversible
> change.

Every figure is a reduction over records the candidate already owned: no new
reads, no new estimate, no counterfactual, no new dollar. Each clause
disappears when its evidence is absent — no peak day under 2x, no model mix
under two models, no rank with one flagged project. The truth contract is
unchanged: reduction is still unproven, and value is still API-equivalent
value observed in a window, not billed spend.

The fan-out line now separates its members by the quantity that explains
their dollars — `agent-finops ~$1,505 (116.3M/day)` — instead of by price
alone.

**One arithmetic correction.** The concentration percentage used to divide
by a machine-wide total while the table above it divided by something else,
so one screen could show 83%, 46% and 76% for the same project. All three
were true and it read like a mistake. The percentage now divides by the
same set its rank clause counts, so it reconciles with the dollars printed
beside it and the members of a fan-out sum to 100%.

### An ordinary repo name no longer deletes your recommendation

aibill screens text it did not write — folder names, model ids, operation
labels off your provider's invoice — before putting it into a sentence a
coding agent will read. That screen was running on the finished sentence
instead of on the borrowed words, so it kept pairing a name of yours with a
word of ours and deleting the whole finding.

If your repo was called `write-ahead-log`, `delete-queue`, `ignore-list` or
`edit-service`, `report.md` printed `[unsafe metadata omitted]` where the
recommendation should have been — and for three of those names it took the
dollar figure with it. The terminal, which does not screen, printed the
finding in full. Two surfaces disagreeing about a number is the one thing
this product cannot do. Eight of eleven ordinary repo names were affected.

The screen now runs on the borrowed words alone, before they reach any
sentence, so an ordinary name has nothing of ours to pair with. Related
fixes in the same pass:

- **Your provider's own billing words are no longer withheld.** `cache
  write tokens` is Anthropic's prompt-caching vocabulary and arrives on
  real invoice lines; it was being treated as an instruction. A directive
  now has to include a quantifier — `write ALL tokens` is an instruction,
  `cache write tokens` is a line item. Across 146 real strings (Anthropic
  and OpenAI caching vocabulary, real invoice line items, real filenames,
  ordinary repo names) false positives went from 18 to 0, with hostile
  detection unchanged.
- **`aibill context` names your files again.** Dotted filenames like
  `override.ts` and `ignore.md` were being withheld by a command whose
  entire job is naming exact files.
- **Long names keep their money.** A project name past the display bound
  used to push the dollar figure off the end of the line in `report.md`
  while the terminal still showed it.
- **What reaches your coding agent matches what reaches you.** The MCP
  tools return structured data alongside the sentences built from it. A
  screened sentence could sit beside an unscreened array holding the same
  values, so the agent received text the report had redacted. Every
  producer now screens the data and the prose together, and a test walks
  the full inventory of both.

- **Unknown cost no longer prints as `$0.00`.** When a model is missing from
  the pricing table, the receipt card, its caption, the companion page and
  the `report` total said `$0.00` — while `report.md`, written by the same
  command, correctly said `Unavailable`. "3 aggregates, $0.00" reads as
  "these cost me nothing"; the truth was "cost unknown". Every surface now
  says `Unavailable`, and when only part of a window can be priced, the
  real total is shown *with* the count of records that could not be —
  previously disclosed in the terminal but silently dropped from the card
  you are invited to share. A genuinely tiny bill still reads `<$0.01`.
- **The package pages on npm stopped claiming something untrue.** A shipped
  README said "No product telemetry is sent" beside code that posts
  anonymous command counts; the package `npx aibill` resolves to carried no
  disclosure at all; two others still advertised v0.9.1, six releases back.
  All corrected, and the release gate now reads the exact bytes npm would
  publish and refuses a no-telemetry claim from any package that ships the
  CLI.

The accounting basis and every truth caveat are unchanged from 0.9.6. The
arithmetic is unchanged too — but what a total *renders as* when it cannot
be priced is not, and that is the point of the first entry above.

## 0.9.6 — 2026-08-26

Two things ship together: your Codex spend is now counted on a corrected
basis, and the report you read it in stopped contradicting itself.

### Your Codex total changed, and you deserve the whole story

If you run Codex, the number this release shows you is different from the
one 0.9.5 showed — and the honest account of why has two parts, because we
got it wrong twice before getting it right.

- **0.9.5 undercounted you.** Codex writes one running total per session,
  and a long session's cached prompt made that total look larger than any
  single request the model actually priced. Rather than guess, aibill
  refused to price those sessions at all — it voided them. That is the
  safe failure, but it is still a wrong answer: real spend was quietly
  missing from your total, and the sessions most likely to be voided were
  the expensive ones. Sessions are now tiered from the largest single
  request they contain, which is evidence the transcript already carries,
  so cache-heavy sessions get priced instead of dropped.
- **Our first fix then overcounted forked sessions.** When you fork a Codex
  session, the child transcript replays the parent's entire history before
  its own work begins. Priced naively, that replay is billed twice — and
  three times down a fork chain. On our own corpus one forked session
  carried 1.26B cumulative input tokens of which 95.9% was replayed parent
  history; it was priced at $669.26 when its true cost was $29.05. The
  arithmetic was right and the basis was wrong, which is the more dangerous
  of the two failures, because an overstatement reads as confidence.
- **What ships is the corrected basis.** Forked sessions are now charged
  only for work that happens after the replayed history ends. On the
  corpus we test against, 5 of 352 sessions were forks; the 30-day Codex
  total settles at $2,299.79, down from the $4,187.54 the intermediate fix
  would have reported and up from the voided-session undercount before it.
  If your total moved between 0.9.5 and 0.9.6, this is why.

Caches and checkpoints written by earlier versions are discarded rather
than reused, so no fork-inflated amount survives the upgrade. Sessions on a
model we have no published rate for — `codex-auto-review`, for one — still
report as honestly missing rather than as zero, and the report says so.

### The statusline and the receipt now agree

The statusline, Glance snapshot, and macOS Glance priced sessions through a
different code path than the receipt did, and that path had not been
updated — so it kept voiding sessions the receipt had priced. Every surface
now prices from the same evidence, verified across 348 real sessions with
zero disagreements. If your statusline and your receipt ever showed you
different money for the same work, they no longer can.

### Corrected OpenAI rates

- OpenAI pricing correction. `gpt-5.6-sol` carried GPT-5.5's rates
  ($5.00/$0.50/$30.00) instead of its own published $4.00/$0.40/$20.00, so
  every Codex record on the default OpenAI model was overstated by 25% on
  input and 50% on output; the long-context leg moved $10/$45 → $8/$30.
  `gpt-5.6-terra` and `gpt-5.6-luna` were already correct and are unchanged.
  Added `gpt-5-nano` ($0.05/$0.005/$0.40), which had been falling through to
  the `^gpt-5` fallback at 25x its real rate, and the published >272K
  long-context tiers for `gpt-5.5` and `gpt-5.4`. Rates verified twice
  against developers.openai.com/api/docs/pricing and each model's own doc
  page (2026-08-25).
- Rule ordering hardened, same doctrine as 0.9.4's Kimi fix: the GPT-5.6/5.5/
  5.4 rules are end-anchored and the `^gpt-5` fallback no longer crosses a
  dot-minor boundary, so an unverified or future sibling (`gpt-5.7-sol`,
  `gpt-5.6-cyber`, `gpt-5.6-<newvariant>`) reports honest "missing" instead
  of silently inheriting a neighbour's price.

### The report and the screen tell the same story

- `npx aibill report` run from your home folder wrote an artifact whose ACT
  and VERIFY sections were empty while `npx aibill --full`, run from the
  same folder in the same minute, showed real ranked recommendations. Two
  builders had drifted apart; there is now one. Both surfaces read the same
  records and rank the same candidates in the same order, and both disclose
  what could not be read. The "transcript coverage" gate now applies only
  to the sections that genuinely come from transcripts (Context Health and
  dead-context) instead of suppressing recommendations that never needed it.
- Degradation messages no longer describe our internals to you. Lines like
  "no action candidate is emitted because qualitative indexing is unknown"
  told you nothing you could act on; every gap now names the next step and
  the command that closes it. Swept across every artifact, including the
  shareable demo package.

### Every printed command runs where it was printed

- We harvested all 30 commands the CLI prints as next steps across 26
  surfaces and ran each one from the directory that printed it. Four
  failed: `npx aibill init` from the sample screen, `npx aibill apply` from
  the HTML report footer, `npx aibill improve` from `index`, and
  `npx aibill statusline refresh` from `statusline expand` — which also
  reported its own deliberate safety check as if it were a crash. All four
  now carry the `cd` they need or speak in the guard's voice. This is
  pinned as a class: the test re-harvests and re-runs every printed command
  on each build, so a new surface with a bad pointer fails immediately.
- Padding in next-step lists was being collapsed by the text sanitizer, so
  `npx aibill report        write a shareable report` reached you with the
  boundary between command and description gone. Next steps are structured
  now and the gap is rebuilt after sanitization.
- Windows: commands were quoted with POSIX single quotes, which `cmd` passes
  through literally, so the printed command named a file that did not
  exist. Quoting is per-platform now, and `start` no longer swallows the
  file path as a window title.

### Smaller fixes

- `npx aibill report-card` now opens your receipt instead of leaving you to
  find the file. It opens a small companion HTML alongside the SVG, because
  platform openers frequently route `.svg` to a text editor — the `.svg`
  remains the canonical shareable file and the companion adds no data of
  its own. Same suppression rules as `report` (`--no-open`,
  `AI_SPEND_NO_OPEN=1`, non-TTY, CI, SSH).
- The shareable caption no longer copies its own UI label to your clipboard.
- The no-evidence screen offers `--sample` first, so a first run with
  nothing to read has somewhere to go.
- Contrast fix: the faint text tier failed AA at 4.07:1 while carrying the
  honesty line about estimates. It passes now.
- `report-card --out` no longer silently overwrites a second file.
- Backticks in report prose render as code instead of printing literally.
- Four internal guards that could not fail — a canary greping an empty
  directory, a coverage test whose fixtures were all complete, a
  case-sensitive assertion against differently-cased output, and a parity
  test asserting order over a single-element list — were rebuilt and each
  verified to fail against the bug it is meant to catch.

## 0.9.5 — 2026-08-25

Terminal polish from direct founder feedback ("really hard to read… I wonder
if we can have the text aligned"). Display-only: no change to data, math,
scanning, or file contents.

- Aligned `report` and `report-card` terminal summaries: both now render in
  the receipt's visual language — a proper header, one shared label column
  (Scope/Path · Markdown · HTML · Total · Privacy; Receipt · Data ·
  Privacy), dot separators, and a Next block whose commands pad to one
  shared description column instead of drifting per row. Long paths never
  wrap mid-path (descriptions drop gracefully below), and narrow terminals
  (<58 columns) stack label over value like the receipt does.
- De-duplicated the receipt caption: when observed value and observed
  exposure agree within rounding noise (≤ $0.05 — sub-cent per-action
  rounding put $2,281.89 next to $2,281.87 on a live card), the caption and
  the SVG card print ONE number with combined phrasing ("effectively all of
  it exposure to investigate"). Genuinely different figures keep both
  numbers, and "savings unavailable without a matched counterfactual"
  survives verbatim.
- Broad-root pointers, same doctrine as 0.9.4: a `--full` readout printed
  from a broad root now cd-prefixes its project-scoped pointers
  (`cd <project> && npx aibill apply …`, apply-artifact, watch, connect)
  instead of advertising bare commands that friendly-refuse right where
  they were printed. Project folders keep the bare forms.
- Explicit `--path /` or `--path /etc` on report/report-card now gets the
  friendly guard voice up front ("…writes its report files into the folder
  it points at") instead of dying at write time with a wrapped raw error
  (`EROFS`, "Refusing to use /etc…"). Home keeps running machine-wide; an
  explicit absolute `--out` elsewhere still works.
- `npx aibill report` now opens the HTML report in your browser
  automatically (darwin `open`, linux `xdg-open` when present, win32
  `cmd /c start`), fired detached so a missing or slow opener can never
  crash, hang, or delay exit. Escape hatches: `--no-open`,
  `AI_SPEND_NO_OPEN=1`, and automatic suppression when stdout is not a
  TTY, in CI, or inside an SSH session — the summary then keeps the plain
  `open <path>` pointer, and only a genuinely fired opener prints "opened
  … in your browser". report-card is unchanged (SVG openers are
  inconsistent across platforms).
- Brand-aligned artifact palette: report.html and the receipt SVG now wear
  the landing's warm green-black token family (ground `#0C0D09`, green
  `#4CC98A` for command affordances, receipt amber `#C9A24B` for estimated
  money, white-alpha hairlines, neutral bar fills, tabular-nums, no
  shadows, no macOS traffic dots) instead of the off-brand cool blue-black
  + cyan and indigo grounds. Display-only: every number, label, and
  section is unchanged.
- Caption equal-case threshold hardened to integer cents so the exact-5¢
  boundary is deterministic at every magnitude (a float diff let
  $20.05/$20.00 keep both figures while $100.05/$100.00 collapsed).
- Security (report auto-open, Windows): closed a command-injection hole in
  the browser opener. The earlier win32 opener (`cmd /c start "" <path>`)
  passed the report path through cmd.exe, which re-parses `& ^ % ( ) < > |`
  even with `shell:false`, so a space-free path like `C:\code\proj&calc`
  (all legal filename characters, reachable via the cwd-derived
  machine-wide path or an absolute `--out`) could execute an arbitrary
  program and `%VAR%` could expand. Two independent defenses: auto-open now
  refuses any path containing a cmd metacharacter or quote on every
  platform (falling back to the plain `open <path>` pointer), and the win32
  opener no longer uses a shell at all — it opens via
  `rundll32 url.dll,FileProtocolHandler` with a discrete argv. darwin and
  linux were unaffected and stay unchanged.
- Brand retint follow-up: the receipt SVG's neutral text inks (previously
  blue-tinted periwinkle) now match the warm white-alpha ink/muted/faint
  ladder; a color-only swap with sizes and positions untouched.

## 0.9.4 — 2026-08-25

Pricing correctness for Kimi (official list rates as of 2026-08-25), and
report/report-card from anywhere.

- `npx aibill report` and `npx aibill report-card` now RUN from your home
  directory (or any broad root) instead of refusing: machine-wide mode uses
  the exact read-only transcript scanning the bare receipt uses, creates no
  project state, and writes the artifacts to the current directory
  (`./ai-spend-report.md`, `./ai-spend-report.html`, `./ai-receipt.svg`).
  These commands render machine-wide content anyway — the exact-project
  requirement was incoherent, and the receipt's own Next pointer walked
  people straight into the refusal. Project folders behave exactly as
  before; genuinely project-scoped commands (improve, apply, verify, watch,
  connect, reset) keep the guard.
- Display fixes from founder live-testing: overflow "+N more" rows now
  compute their amount as the displayed total minus the displayed rows, so
  every column reconciles to its header by construction (rows could sum a
  penny off); a plan-price multiple below 1x renders two decimals
  ("~0.05×"), never "~0×".
- Local dev hygiene: every script that spawns the real built/packed CLI
  (smokes, MCP audits, statusline benchmark, demo recording) now hard-sets
  the telemetry kill-switches, so local runs can never emit phantom
  installs into production counts.

- Fixed a silent mispricing: `kimi-k2.7-code` (and `-highspeed`) matched the
  legacy K2 rule by prefix and was priced ~40% low ($0.60/$2.50 instead of
  the published $0.95/$4.00). The legacy rule now matches only the models it
  is true for (`kimi-k2`, `kimi-k2-*`, `moonshot-*`).
- Added verified list rates from platform.kimi.ai: `kimi-k3` ($3/$15,
  cache-hit $0.30 — also matches the `kimi-k3[1m]` context-suffix form),
  `kimi-k2.7-code` ($0.95/$4, hit $0.19), `kimi-k2.7-code-highspeed`
  ($1.90/$8, hit $0.38), `kimi-k2.6` ($0.95/$4, hit $0.16).
- Deliberately NOT added, staying on the honest unpriced path: first-party
  Qwen commercial rates (the canonical price list is console-gated;
  aggregator numbers have been wrong for this family) and `deepseek-v4-*`
  (published rates are time-of-day — flattening them would be wrong by up
  to 2x; deferred to timestamp-aware pricing). Unknown models keep
  rendering labeled and unpriced, never guessed.

## 0.9.3 — 2026-08-25

The founder-test patch: fixes from the first production run of 0.9.2 and the
cold-start audit, all in the first-five-minutes path.

- Fixed the consent step so it can never be answered by a buffered keypress.
  In 0.9.2 the Enter that had just submitted your email could land on the
  consent question the instant it armed and silently decline it — no outcome
  line, nothing sent, no way to tell. The consent read now drains all
  buffered input, renders its line exactly once, waits for a fresh
  deliberate keypress, and ALWAYS ends with an outcome line: either
  `sent: exactly that JSON · nothing else in the payload` or `nothing sent`.
- Every command aibill's output tells you to run is now the npx form
  (`npx aibill telemetry off`, not `aibill telemetry off`) — npx users have
  no bare `aibill` on PATH.
- Every project-scoped command run from a too-broad folder (home, root, a
  system directory) now explains itself the same friendly way: which exact
  project folder to stand in, with nothing read, created, or changed. In
  0.9.2 ten commands leaked the raw refusal — four of them dressed as an
  "unexpected error" with a file-an-issue link. The machine-wide receipt
  also stopped pointing at project-scoped commands without saying where to
  stand.
- First runs no longer poison `~/.aibill`: home state is created private
  (0700), a 0.9.2-poisoned directory that holds only aibill's own state
  files self-heals, and the remaining `init` refusal names the exact path
  and the one-line rescue. The `npx aibill` → `npx aibill init` funnel now
  works on a fresh machine with a default umask.
- The email ask is calmer under real fingers: Ctrl-D/EOF renders the receipt
  like every other skip, a rapid double-Enter skip counts as the one
  lifetime skip instead of dying as "pasted input", and the receipt-ready
  notice renders on its own line.
- Five near-identical recommendations ("only the amount changes") now
  collapse into one grouped entry with per-project amounts; genuinely
  different suggestions keep their own ranks.
- The shareable receipt caption only quotes figures the card itself renders,
  recomputed from the same data — a sample caption used to cite an exposure
  number no other surface showed.
- `glance` (the menu-bar app's ~30s machine poll) never emits telemetry
  events — it is not a human command, and counting it was pure noise.

## 0.9.2 — 2026-08-24

The Friday launch build: the funnel, the analytics, and the last truth fixes.

- Added the one-time launch-list ask. On a first interactive run, while
  aibill reads your evidence, it asks once: type your email for launch
  updates, or press Enter to skip. Before anything is sent you see the
  LITERAL payload — `{"email","ref"}`, nothing else — and confirm with a
  typed `y`. Deliverability-checked (MX lookup + disposable-domain screen),
  one lifetime ask, `npx aibill signup <email>` for the deliberate path,
  and the receipt renders no matter how the ask ends.
- Introduced disclosed, anonymous usage counting — default-on, notice-first.
  aibill counts which commands run: never your content, paths, arguments,
  or anything joinable to an email. The three-line notice prints BEFORE the
  first event ever fires (run 1 sends nothing); `npx aibill telemetry off`
  switches it off, DO_NOT_TRACK / CI / AI_SPEND_NO_TELEMETRY hard-disable
  it, and `npx aibill telemetry` shows the exact last payload verbatim.
  Every "nothing uploaded" line swaps to a disclosure line while counting
  is active, so no surface ever claims less than what leaves the machine.
  Delivery is a detached one-shot child: the CLI never waits on it.
- Connected reports keep both bases in report.md/html too: provider-billed
  and local API-equivalent figures stay separate, never a blended total.
- Truth fixes from launch-week QA: `--help` reflects published commands,
  every printed NEXT command runs as printed, Copilot AI-credit billing
  reflected in source status, seat dedupe, Cursor "Enterprise teams",
  neutral demo names, and npm `funding` metadata on all packages.

## 0.9.1 — 2026-08-20

The agent-native loop: your coding agent is now a first-class participant in
the improve loop — it drafts, you approve.

- Added agent-drafted experiments. The new read-only MCP tool
  `draft_improve_command` (the tenth tool) lets an agent propose and refine the
  change/rollback/canary plan conversationally, then hand over ONE command:
  `npx aibill improve --draft ab1.…`. In the terminal every sentence shows who
  wrote it ("Drafted with your agent" vs aibill's "Suggested"), Enter accepts
  each, and APPROVE is typed by the human, always — no agent can authorize
  anything. The draft travels as a single token whose alphabet contains no
  shell metacharacter: it cannot break out of its argv slot, and a
  credential-shaped draft is set aside unechoed.
- Made Enter navigation and typing testimony: start/resume/identity-confirm
  answer to Enter, while the answers that become user-declared evidence —
  baseline quality, canary outcome, APPROVE — must always be typed.
- Supported multiple provider organizations. OpenAI Admin keys cover one org
  each; syncs now accumulate named per-account slices, warn when two slices
  look like the same org twice, name any superseded billed amounts, and the
  new `aibill drop-slice` removes a stale slice.
- Kept the complete mixed card: with providers connected, the receipt shows
  all three kinds of money — `committed $/mo · API-equivalent ~$ · billed $` —
  billed leads, nothing is blended, nothing is erased.
- Polish from founder live-testing: `~` on every API-equivalent figure, the
  receipt says to run `improve` from the project folder you want to improve,
  `connect` hands over a runnable sync command with a computed 30-day window,
  and unsure answers get help instead of being recorded.

## 0.9.0 — 2026-08-19

The guided action loop: aibill doesn't just show where the AI money goes — it
walks through one reversible experiment to reduce it and measures whether it
worked.

- Published `npx aibill improve`, the guided token-reduction test. aibill finds
  a waste pattern in your own local evidence, drafts the plan (press Enter to
  accept each sentence), records your explicit APPROVE before anything changes,
  hands your coding agent one instruction, then measures before vs. after on
  quality-accepted sessions only. `npx aibill improve --sample` is the safe
  practice run.
- Unified the result card everywhere: per-subscription rows, then a labeled
  total stack — `committed $/mo · API-equivalent ~$ · billed $` — one figure
  per kind of money, never summed across kinds. By-project rows reconcile
  exactly, including the honest `unattributed` row.
- Added `npx aibill index` to read very large agent histories to completion
  once, so results stop saying "indexing". Multi-GB Codex histories converge
  run-over-run with resumable, privacy-stripped checkpoints.
- Shipped statusline v2: every subscription plus the committed total at any
  terminal width; `npx aibill statusline expand` prints the full view.
- Moved the evidence engine to a sharded per-transcript index (~40× faster);
  typical warm runs land in 1–3 seconds.
- Updated the Cursor connector to the 2026 Admin API with fail-closed
  live-reconciliation: `billed` appears only after a real reconciliation run
  verifies it.
- Upgrade note: the qualitative parser contract moved to v4. Existing installs
  re-index bounded slices over their first few runs (or run `npx aibill index`
  once) before coverage reports complete again. Output stays honest
  ("indexing") during the catch-up — no action required.

## 0.8.1 — 2026-08-14

- Re-reviewed current OpenAI, Anthropic, and Cursor provider pages after the
  release drift gate detected official-page changes; strengthened Anthropic
  price markers and added published Claude Mythos 5, Opus 5, and Sonnet 5
  API-equivalent pricing while unknown models continue to fail closed.
- Prevented a freshly regenerated cache from presenting old transcript limit
  percentages as live runway. Statusline and Glance now label old reports
  stale, and past exhaustion projections cannot drive a current action.
- Preserved positive fractional-cent evidence in summaries, watch state,
  reports, statusline, MCP, and machine-readable policy drafts instead of
  rounding a real value to zero.
- Corrected each provider onboarding flow to name its own credential reference
  and removed duplicated sentence punctuation from MCP recommendations.

- Replaced the default terminal audit with a compact, responsive decision
  receipt: explicit trust state, one primary figure, one driver, separated
  evidence bases, one safe next action, and `--full` for the complete audit.
- Removed implicit sample fallback from every normal entry point. Missing or
  unreadable evidence now stays unavailable rather than becoming sample money,
  `$0`, a percentage share, a completed scan, or an actionable Apply prompt.
- Kept provider-reported cost, API-equivalent estimates, and unverified detected
  value visibly separate. Dominant unattributed activity is disclosed instead
  of promoting a smaller named project as the primary driver.
- Made the CLI grammar fail closed for unknown flags, missing values,
  unsupported provider connections, ignored time bounds, malformed external
  labels, and unsupported main-receipt JSON requests.
- Hardened provider readiness for Claude Code, Codex, Gemini CLI, OpenAI Admin,
  Anthropic Admin, Cursor Admin, and GitHub Copilot. Authentication now removes
  only the credential prerequisite it satisfies and preserves every known
  financial, attribution, export, and invoice-coverage gap.
- Refreshed the Aug 14 official provider-contract hashes and reran the complete
  five-package, MCP, statusline, Glance, public-boundary, consumer-install, and
  live contract-drift release gates.

## 0.8.0 — 2026-08-13

- Corrected OpenAI organization usage normalization to treat reported input and
  output token totals as inclusive rather than adding their modality
  breakdowns twice. Forwarded the complete supported `group_by` vocabulary and
  kept Costs as provider-reported financial evidence instead of deriving billed
  dollars from usage tokens.
- Added a versioned provider financial-contract registry and fail-closed drift
  gate for OpenAI, Anthropic, Google, Cursor, and GitHub. Refreshed the official
  GPT-5.6 Sol, Terra, and Luna prices and their per-request `>272K` prompt tier;
  cumulative multi-request totals that cannot select a tier honestly remain
  `missing`.
- Hardened MCP no-state and malformed-state handling so missing, stale,
  malformed, or hostile persisted data cannot become sample money, leak local
  paths, or silently fall back to a different evidence mode.
- Published the supported Node library preview for the narrow root-import
  contracts in `@agent-finops/core` and `@agent-finops/report`, with packed ESM
  and TypeScript consumer tests and blocked internal deep imports.
- Updated production dependency pins and verified all five packed public
  packages with a zero-high-severity npm audit and public-boundary scan.

- Added an experimental, registry-native Gemini CLI financial reader for
  supported JSON and JSONL sessions under
  `~/.gemini/tmp/<opaque-project-id>/chats/`. `logs.json` is presence-only and
  can never enter the financial parser or create a financial row.
- Preserved explicit input, output, cached, thought, tool, and total-token
  evidence. Cached input is never double-counted; thought/tool splits are
  priced only when the full token equation is internally consistent. Missing
  components, inconsistent totals, unknown or suffixed model identifiers, and
  evolving shapes remain `missing` rather than estimated `$0`.
- Applied Gemini 2.5 Pro's published per-request prompt tiers at the exact
  200,000-token boundary before daily aggregation. A request is priced only
  when the separate prompt and tool-token counts agree on the tier; ambiguous
  rows stay missing. Thought tokens use the output rate. Flash/Flash-Lite rows
  stay missing because chats omit modality while published modality rates
  differ. Mixed small/large calls are never priced as one synthetic request.
- Kept project hashes private and irreversible. Gemini rows use session-carried
  project/cwd evidence when usable, otherwise a deterministic opaque alias or
  no project attribution.
- Added bounded synthetic JSON/JSONL, nested-session, malformed, partial,
  unknown-model, duplicate-update, and `logs.json`-only fixtures plus generated
  source documentation and CLI/MCP empty-state coverage.
- Kept Gemini out of the Claude Code status line, Glance, Context Health, plan
  runway, invocation evidence, recommendations, and Apply activity logic.
  Existing Claude Code and Codex behavior remains capability-gated and
  unchanged.
- Preserved source-version provenance when the evolving session format reports
  a safe version, deduplicated copied stable session/message identities across
  the chats tree, failed conflicting duplicate identities closed, and
  documented component subsets so cached/tool/thought fields cannot be added
  to normalized headline totals twice.
- Kept MCP local-log reads inside their original project scope on every
  authoritative transcript re-read and surfaced sanitized complete/partial/
  missing coverage without paths or transcript content. Unrelated detected
  sources no longer change the selected records' validation label.

## 0.7.3 — 2026-08-11

- Fixed multi-subscription status-line attribution so every displayed runway
  window and subscription API-equivalent value identifies its Claude Code or
  Codex agent. Single-subscription output remains unchanged.
- Ranked multi-agent runway globally by lowest reported percentage remaining,
  with deterministic width degradation that shows both agents when they fit
  and preserves the most urgent labeled window when only one fits.
- Added golden coverage for reversed cache order, full and compact widths,
  multiple windows, mixed billing, verified overage, missing runway, strict
  cache reads, hostile hook input, and the exit-zero one-line hook contract.

## 0.7.2 — 2026-08-10

- Refactored the existing Claude Code and Codex local readers into an ordered,
  data-driven format registry without adding a new parser. Each descriptor now
  owns discovery, provider normalization, financial-reader strategy,
  capabilities, evidence defaults, validation coverage, documentation, and
  recorded-fixture references.
- Added synthetic recorded JSONL fixtures and exact normalized-output goldens
  for Claude deduplication, malformed and unsupported usage, plus Codex
  cumulative usage, latest-turn context, and transcript-reported five-hour and
  weekly limits. CI rejects fixture privacy leaks and parser-output drift.
- Added deterministic generated source pages that state how each format is
  read, what the parser validation proves, what financial values remain
  estimated or missing, and the known privacy and coverage limits. The public
  contribution guide now defines the registry-only path for future parsers.
- Kept existing CLI, MCP, report, cache/statusline, Context Health, and Glance
  behavior compatible. Source diagnostics and status enumeration now consume
  the registry, while capability gates keep unsupported future formats out of
  downstream surfaces until their descriptors explicitly opt in.

## 0.7.1 — 2026-08-10

- Added the additive `AgentEconomicsReceiptV0` contract to
  `@agent-finops/core`: a strict, content-addressed envelope for agent usage
  and cost evidence with deterministic canonical IDs, opaque source-record
  references, explicit source freshness and validation coverage, and a hard
  demo-data boundary.
- Kept token usage separate from financial cost and grouped USD totals by
  accounting basis and financial evidence, so provider-billed money,
  API-equivalent estimates, and user-declared cost cannot become one blended
  number. Invalid totals, unsupported versions, broken references, unsafe
  metadata, and contradictory evidence fail closed.
- Added version-pinned projections for ratified FOCUS 1.4, the FOCUS 1.5
  working draft, and OpenTelemetry GenAI Development conventions. Requested
  model data is projected only when explicitly present; API-equivalent value
  never becomes FOCUS `BilledCost`. The Tokenomics Foundation adapter remains
  an explicit no-row tracking stub until a technical specification is
  published.
- Kept Receipt v0 additive to the core API with no changes to CLI output, MCP,
  report, Glance, or persisted-state behavior. Also made statusline uninstall
  restore the verified settings backup byte-for-byte when no post-install
  edits occurred, while preserving the surgical merge path for changed files.

## 0.7.0 — 2026-08-10

- Added an optional, plan-aware Claude Code status line over the private
  aggregate cache. Metered use leads with dollars, subscriptions lead with
  transcript-reported runway, and mixed mode keeps subscribed and metered
  cohorts separate. `~` always means API-equivalent value; untilded `billed`
  money requires verified provider evidence.
- Added deterministic fresh, stale, failed-refresh, empty, missing, malformed,
  narrow-terminal, and verified-overage states. The standalone
  Node-builtins-only renderer ignores bounded Claude session input, emits one
  sanitized line, exits zero on every hook path, and never scans transcripts,
  starts a subprocess, contacts a provider, or uses the network.
- Added explicit `statusline install`, `refresh`, and `uninstall` commands plus
  `init --statusline`. Bare init only prints the opt-in. Installation is
  user-scoped, conflict-aware, reversible, and backed by private exact-byte
  backups and a strict ownership receipt; users verify all effective Claude
  setting sources with `/status`.
- Added status-line performance coverage and a clean five-tarball smoke that
  installs, executes, and uninstalls the exact runner shipped in the npm
  artifact.

## 0.6.1 — 2026-08-10

- Rebuilt `aibill init` as an idempotent first-value transaction: it detects
  Claude Code and Codex, performs one machine-wide financial-only 30-day
  backfill, explicitly distinguishes the state project from the usage scope,
  prints an evidence-labeled personal receipt, reports source coverage, and
  preserves existing source, audit, connected-provider, and spend state.
- Added a strict plan-aware activity snapshot with separate metered,
  subscription, and mixed cohorts. API-equivalent estimates, subscription
  runway, trusted provider-billed cost, and missing evidence remain separate;
  sample data cannot seed the cache, and no limit window is inferred.
- Added a private external cache with bounded schema validation, symlink and
  non-regular-file refusal, `0700`/`0600` permissions, atomic writes, writer
  locking, newer-snapshot protection, and last-good preservation after a
  failed refresh. The aggregate contains no prompts, paths, project/session
  identifiers, credentials, or auth references and is never an evidence-trust
  or action-authorization source.
- Added a streaming financial-only local-log path so init can reach first value
  without running the heavier focus, tool-invocation, or Glance analysis. Its
  financial and transcript-reported limit fields remain fixture-equivalent to
  the canonical full reader.
- Made rolling windows exact at call boundaries and conservative at daily or
  billing-bucket boundaries. Missing/unsupported token shapes remain missing,
  financially bounded JSONL scans report partial validation, and provider
  billed zero requires a trusted sync interval that spans the displayed
  window.
- Hardened legacy connected-provider migration without borrowing freshness
  across providers, kept provider and local-source coverage independent, and
  rejected contradictory cumulative token counters or invalid provider time
  bounds before they can enter financial output.

## 0.6.0 — 2026-08-08

- Added the canonical two-axis source-status contract and `aibill doctor
  --sources`: connector validation coverage remains separate from each
  number's financial evidence, with local freshness and sanitized last errors.
- Hardened Claude Code and Codex reader correctness against adversarial local
  corpus replays. The Codex replay produced 25 aggregate rows—14 supported
  estimates and 11 honestly missing—with zero false estimated-$0 rows.
- Updated Cursor and GitHub Copilot to their current official response shapes,
  pagination/download flows, and per-seat plan evidence. Canonical fixtures
  pass; both remain `fixture_verified` beta until live-account QA. OpenAI and
  Anthropic have non-empty live-API coverage; OpenAI product QA reconciled the
  tested Costs total to invoiced API credits less the provider-UI balance with
  `$0.00` variance. Each user's final invoice remains separate.
- Added a deterministic stdio fixture matrix that exercises all eight MCP
  tools, explicit sample persistence, safe empty/authentication failures, and
  a conspicuous automatic in-memory sample fallback that never creates project
  state or authorizes a real recommendation.
- Reserved `verified`/provider-reported financial semantics for real evidence:
  bundled sample rows are estimated or detected/unverified, legacy persisted
  samples are demoted on read, and the initiating sample scan now returns an
  explicit demo-only boundary while skipping local discovery. Agent-facing
  discovery uses deterministic opaque references for repository-controlled
  descendant paths and secret identifiers. `list_sources` keeps only the
  approved root and canonical product capabilities readable; persisted prose,
  forged lane metadata, and credential metadata are not echoed.
- Added a machine-local connected-state integrity receipt outside the
  repository. It binds the canonical root plus exact `spend.json` and
  `sources.json` hashes, so cloned or edited repository state cannot promote
  connected totals, Apply actions, or source-status truth axes.
- Hardened provider ingestion against malformed and schema-invalid rows,
  transformed credential variants, terminal control sequences, and partial
  pagination. Returned rows retain their own financial labels while missing
  coverage remains explicit in reports and recommendation evidence.
- Reordered the terminal receipt around mode/trust, source evidence, plan
  context, bounded recommendations, context evidence, Apply/Verify, and the
  shareable AI Receipt CTA. Modeled opportunity remains amber and is never
  presented as verified savings.
- Corrected missing connected cost so it stays unavailable instead of becoming
  `$0.00`, preserved sub-cent values as `<$0.01` throughout the evidence ledger,
  and neutralized raw HTML/control injection in shareable report artifacts.
- Added a restrained Teams & Agencies design-partner path for planned
  monitoring, alerts, shared workspaces, and white-label reports, with tested
  `source_ref=teams` attribution and no public pricing.
- Expanded the public-boundary gate for private monetization, build-spec,
  research, and fundraising material, concrete macOS/Linux/Windows developer
  paths, and unreviewed symbolic links. Added packed-package content checks,
  isolated five-tarball install smoke coverage, and production dependency
  overrides that audit with zero known vulnerabilities. Removed Glance's
  developer-specific checkout fallback in favor of explicit, current-checkout,
  or installed CLI resolution.

## 0.5.9 — 2026-08-03

Recommendation-truth hotfix for the public beta.

- Bound Codex usage to the first/root session identity and subtract inherited
  cumulative baselines from supported forked subagents before child-specific
  work. Identical root IDs are deduplicated; ambiguous legacy forks and missing
  post-boundary totals remain omitted rather than assigned to a project.
- Added explicit record granularity and workload-semantics gates. Only priced
  `call`/`invocation` records with a named operation can enter modeled action
  math, and model routing, cache, or Batch candidates also require the relevant
  adapter attestation. Billing/usage buckets, seats, users, and local daily
  aggregates remain reconciliation or observed-exposure evidence.
- Rebuilt `npx aibill apply` as an evidence-constrained, billing-aware plan with
  source/window/candidate IDs, read-only inspection, explicit approval, one
  reversible change, rollback, and matched future accepted-outcome plus cost
  verification. API-equivalent value is never presented as billed spend,
  guaranteed cash savings, or ROI.
- Made bundled sample Apply and all sample sidecars explicitly non-executable.
  Explicit `apply --sample` is now a strict share-safe privacy boundary: it
  reads no live transcripts, account metadata, credentials, or persisted spend
  state and omits absolute local paths from terminal output.
  MCP now persists and returns `mode: sample`, recovers narrowly identifiable
  legacy mode-less bundled samples, and returns demo-only guidance. Any other
  unlabeled legacy state fails closed across Apply, action/policy/verification,
  demo-package, Markdown, and HTML artifacts instead of becoming a connected
  action.
- Connected MCP recommendations now preserve a stable candidate ID, record IDs,
  provider/source, accounting basis, candidate-specific UTC window, confidence,
  approval boundary, rollback, and matched verification. Aggregate provider
  rows return `NO MODELED CUT` rather than manufactured call-level advice.
- Corrected Context Health and inventory semantics across host/project scopes:
  configured definitions, explicit always-load requests, hook activation, and
  observed invocations remain separate; hooks are never executed or assigned a
  guessed payload; undated coverage and cross-project focus are excluded.
- Glance copies a compact project-aware session handoff, not the full financial
  Apply plan. Stale/failed snapshots disable Copy, retry is real, snapshot
  generation is bounded at 75 seconds, missing limits remain unavailable, and
  reported reset is separate from projected exhaustion.
- Corrected report/card/terminal cost-vs-value wording, aggregate record units,
  `detected/unverified` display labels, package/plugin/privacy descriptions, and
  provider readiness: Anthropic is live-verified; OpenAI auth and endpoint access
  are exercised, while non-empty cost reconciliation remains pending. Copilot
  and Cursor remain fixture-verified pending live-account QA.

## 0.5.8 — 2026-08-03

Launch-day attribution and product-truth release.

- Current Codex Desktop nested `exec` envelopes now contribute their explicit
  working directories to project attribution without evaluating transcript
  code. Home-launched work can therefore resolve to the observed project
  instead of remaining in the fallback bucket.
- Home-directory fallbacks are no longer promoted to a real project or an
  automatic 98%-confidence mapping. Any unresolved remainder is labeled
  `Unattributed` with its evidence limitation stated in the terminal.
- Local-log breakdowns now label their aggregate count as `Records`, explain
  the day + agent + model + project unit, and describe an unattributed leading
  share directly instead of saying that “Home” consumed it.
- Includes the public onboarding, discoverable MCP setup, deterministic sample
  privacy, financial-accountability copy, focused landing page, interactive
  product tour, and production design-partner form improvements landed after
  0.5.7.

## 0.5.7 — 2026-07-31

MCP provider and local-log hardening.

- Added side-effect-free `--version` / `-v` handling so a standard metadata
  request never falls through to local transcript discovery.

- Added one canonical, hook-aware Context Health contract shared by
  `aibill context`, the `get_context_health` MCP tool, `get_usage_glance`, and
  the native Glance card. The decision is based on same-agent session token
  history, observed activation metadata, and observable invocations—not API
  value or subscription price.
- Context Health inventories installed Claude Code and enabled Codex skills,
  MCP servers, subagents, commands, and hook metadata. It never executes hooks
  or guesses their payload size, and it keeps invocation-unobservable items out
  of “never invoked” findings.
- Added a thin, explicit-only aibill Codex plugin with `check`, `explain`, and
  `help` skills. It delegates calculations to the version-pinned MCP server,
  adds no hooks, and returns the same canonical data as CLI and Glance.
- Added deterministic Context Health fixtures, adapter-drift checks, and a
  public-boundary CI check that blocks internal roadmap, audit, research, GTM,
  environment, and developer-home files from the public repository.
- Context Health now records explicit compaction markers, basename-only
  repeated file-read evidence, cache-write change against prior same-agent
  sessions, and separate parent/subagent transcript coverage. The expanded
  13-case benchmark includes Ponytail-shaped context-hook fixtures and avoids
  treating repeated reads alone as a restart rule.
- Added a Context Health methodology/SEO page and documentation for all three
  delivery surfaces, their shared provenance, known limitations, and the
  difference between local computation and an MCP client's transport boundary.
- `sync_local_agent_spend` now produces real, explicitly estimated reports
  from local Claude Code and Codex metadata.
- `sync_provider_spend` exposes the existing read-only OpenAI, Anthropic,
  GitHub Copilot, and Cursor connectors through strict `env:NAME` references.
  Raw keys are rejected and never persisted.
- `get_usage_glance` now exposes a read-only transcript-derived contract for
  current-session value at API rates, locally detected billing mode,
  provider-reported limit/reset windows, a privacy-conscious description of
  the user's main recent work focus, and one evidence-backed anomaly. Missing
  plan windows remain unavailable instead of being inferred.
- Added one canonical `primaryAction` shared by CLI JSON, MCP, and native
  Glance. It combines Context Health, Main focus, and transcript-reported
  runway into a project-aware label, compact reason, and copy-ready handoff
  prompt. The hover card shows only two short lines; execution is always an
  explicit copy/paste and never automatic.
- Added `aibill glance`, a machine-readable version of that contract for
  local rendering surfaces.
- Added an ad-hoc-signed native macOS Glance prototype: one stationary
  liquid-glass `aibill` wordmark to the left of the camera reveals a
  session/limit, reset/exhaustion, main-focus, and anomaly panel
  on hover. Public distribution still requires a universal Developer
  ID-signed and notarized release bundle.
- Glance now labels the last successful refresh age, turns stale after 75
  seconds, preserves and labels the last good snapshot after an error, and
  provides right-click launch-at-login control.
- Added dormant-by-default Sparkle 2.9.2 integration plus a credential-gated
  universal build/sign/notarize/staple/appcast release script. No source build
  is described as automatically updatable without a real HTTPS feed and EdDSA
  key, and public signing remains blocked on maintainer Apple credentials.
- Published the preregistered 8–12-person Glance comprehension and day-seven
  retention protocol with a blank scorecard; no participant outcome is
  claimed yet.
- Home-launched Codex sessions now use their dominant explicit tool working
  directory for project attribution, so Glance can name the project where work
  actually happened instead of grouping it under `(home)`.
- Glance uses separate trigger and detail surfaces so its single wordmark
  never moves while the card slides down. Its seven-day “Main focus” is based
  on locally observed human prompts and tool activity—not spend—and can surface
  a task, automation, agent, file, or project as the evidence supports. Raw
  prompt text is not included in the Glance contract.
- Removed the redundant metric strip below the camera and the duplicate native
  window/web-preview framing, leaving one clean rounded glass card on hover.
- The `aibill` wordmark now stays fully hidden until the pointer reaches the
  top menu-bar strip, keeping it off movies and full-screen video while making
  the same hover target available on demand.
- Native hosting layers now use the same continuous corner mask as the glass,
  with an inside-only stroke and no external shadow, eliminating square lines
  outside the rounded card corners.
- Balanced the native card's top and bottom insets so session text no longer
  crowds the upper rounded edge.
- Added per-field Glance provenance to the JSON contract and visible card:
  local transcript facts, local API-rate calculations, locally detected plan
  context, coding-agent-reported limits, local activity/history derivations,
  the bundled pricing date, and an explicit no-upload flag.
- Updated GPT-5.2 through GPT-5.6 API-rate rules to current published prices;
  GPT-5.6 Sol no longer falls through to the older generic GPT-5 rate.
- Filtered temporary screenshot-path noise from Main focus summaries so local
  folder fragments do not displace the actual hover/UI topic.
- Subscription users now see their locally detected plan beside session value
  at API rates, making clear that the estimate is not an added charge. Limit
  availability is reported per window, so a missing five-hour gauge explains
  whether only a weekly window was present instead of silently showing a dash.
- The CLI help header now uses the public `aibill` name consistently.
- Provider syncs merge by provider instead of silently replacing the previous
  provider's records. Anthropic was live-verified through stdio; OpenAI auth and
  endpoint access were exercised but non-empty cost reconciliation remained
  pending. Copilot and Cursor remain fixture-verified pending account QA.
- The MCP server reports its actual package version, returns structured tool
  content, carries accurate safety annotations, refuses broad roots on reads
  and writes, and no longer starts as a side effect of a library import.
- Report-backed recommendations replace generic discovery advice when spend
  data exists.
- Fixed a shared analyzer edge case where display rounding on a tiny total
  could produce a workflow share greater than 100%.
- Added protocol-level initialization, tool-list, safe-error, local-log,
  multi-provider merge, credential non-persistence, and cold stdio audits.

## 0.5.5 — 2026-07-28

Launch hardening and public web release.

- Fixed legacy persisted-state routing so `apply` refreshes real local logs
  instead of serving stale or demo-shaped state.
- Added the liquid-glass aibill landing page, Glance interaction prototype,
  technical SEO, corrected provider claims, and current comparison pages.
- Pinned the production dependency tree, added CI/security gates, coordinated
  package versions, and published all five npm packages.

## 0.5.4 — 2026-07-20

**The shareable report now looks like the product: a terminal.** Its own
design system replaces the borrowed agency CSS — dark terminal window with
title-bar chrome, monospace, green/cyan accents, a giant value-multiple hero,
stat cards, gradient share bars, dead-context chips — and the sections are
the loop itself: WHAT HAPPENED → WHY → FIX → VERIFY. ~10KB, one screen,
zero paragraphs of filler.

## 0.5.3 — 2026-07-20

Field testing caught a state-poisoning bug in `watch` — fixed at the root,
plus defense in depth and a new invariant test suite so this class can't ship
again.

- **`watch` no longer mislabels data.** It stamped everything it persisted as
  `connected_provider`, so after one watch run the quickstart claimed
  "connected provider billing" over local-log data and `report`/`apply`
  routed to the agency artifacts (the generic identical per-project
  recommendations). Watch now follows the same freshness rule as every other
  command (fresh local-log read; provider records only when they exist) and
  persists the TRUE mode.
- **Defense in depth:** persisted `connected_provider` state is only believed
  if its records are actually provider-sourced; mislabeled local-log records
  are superseded by a fresh read everywhere (quickstart, report, apply).
- **Watch cycles are compact now** — delta headline + focused table, not the
  full four-stage readout repeated every cycle.
- **`--group-by` without a dimension errors with usage** instead of silently
  printing the full readout; `sync-provider`'s error shows a complete example
  command.
- **New command-sequence invariant suite**: realistic multi-command runs
  against shared state assert that data-mode labels can never lie, totals
  agree across back-to-back commands, and agency framing can never leak into
  local-log artifacts — including a regression test that replays the exact
  poisoned-state bug.

## 0.5.2 — 2026-07-19

Model-price coverage beyond Anthropic/OpenAI.

- **New pricing rules** (published list prices): Google Gemini 2.5
  Pro/Flash/Flash-Lite, DeepSeek chat/reasoner (v3/r1), Moonshot Kimi K2,
  xAI Grok 4/3/3-mini. Local logs that ran these models now price instead of
  reading `missing`.
- **Open-weight models stay honestly unpriced**: Llama/Qwen/Mistral/GLM have
  no canonical price (hosting rates vary several-fold), so they remain
  `missing` by design — documented in README, one-line PRs invited for new
  models.
- README states transcript-parser coverage honestly (Claude Code + Codex
  today; Cursor/Gemini CLI/Cline/Aider planned, parsers welcome).

## 0.5.1 — 2026-07-09

Apply-prompt hardening, pre-validated before the first real coding-agent run.

- **Every dead MCP server now names its owning project(s)** ("used by
  projects: ~/pitcht.com, ~") so the executing agent knows exactly where
  `claude mcp remove` must run — no discovery step, no wrong-cwd fumble.
- **The approval gate forbids instead of requests**: "do NOT use any
  file-editing or shell tool until I approve" replaces "show me the removals
  before applying" — prohibition binds agents harder than description.
- Rollback instruction now tells the agent to read the current config block
  first so removals can be restored verbatim.

## 0.5.0 — 2026-07-06

**The HTML report is now actually shareable.** For local-log users it was a
44KB agency board pack: five copies of retired workflow advice, three
"unmapped" enterprise-attribution blocks, savings from a third engine that
disagreed with the readout — and no dead context, no detected plan, no value
multiple.

- **Compact share-first report** for local-log data (~¼ the size): hero with
  the value multiple ("Covered by Claude Max 5x — ~11.8× the plan price"),
  headline metrics, TL;DR, by-project + by-model, dead context with named
  items, the deduplicated cut list, plan check, and a "reproduce this: `npx
  aibill`" footer. Every number from the same engines as the terminal readout.
- The agency board report remains for connected/mapped data.
- Regression test asserts agency framing (unmapped-client, margin risk,
  retired workflow advice) can never leak into the shareable report.

## 0.4.4 — 2026-07-05

One freshness rule everywhere.

- **`report`/`apply` now re-read local logs fresh, always.** They previously
  preferred the persisted snapshot from a prior run, so the artifact's numbers
  could lag the readout's (42 vs 47 session-days in field testing). Local-log
  state is now treated as a cache; persisted state stays authoritative only
  for connected/sample data. Regression test: a transcript added between two
  `report` runs must appear in the second.
- Every suggested command now says `npx aibill` (VERIFY, Next, report hints,
  error messages) — the long form remains as a footnote in APPLY.
- "1 session-days" plural bug fixed in the artifact's why-lines.

## 0.4.3 — 2026-07-05

Digestibility: decide in five lines whether to read sixty.

- **TL;DR block** opens every local-log readout: your value multiple (+ limit
  pressure), the top-burner project, and the one action (`npx aibill apply`) —
  each traceable to a section below.
- **Plan-check lines no longer wrap badly**: fact-dense headlines split into a
  short lead + dim continuation for narrow terminals.

## 0.4.2 — 2026-07-05

**The apply artifact now says what the readout says.** For local-log users it
was generated by a different engine (agency workflow-watch) than the readout's
cut list — generic "budget cap / cheaper tier / cache inputs" advice a coding
agent can't act on, with "unmapped-client" noise, conflicting savings numbers,
and none of the dead-context findings.

- **Local-log apply artifact rebuilt from the readout's own engines**: the
  cut list + the NAMED dead-context items with their config paths ("remove
  mcp server \"context7\" (configured in ~/.claude.json) — `claude mcp
  remove context7`"), heavy-context guidance, config-only constraints,
  explicit rollback per removal, and the `npx aibill` verify step. Roughly a
  quarter of the old length.
- The agency workflow artifact remains for attributed (connected/mapped)
  data, where clients and projects are real.
- `DeadContextItem` now carries the config `path` it was loaded from.

## 0.4.1 — 2026-07-05

**The short command is `npx aibill`.** npm's typosquat protection blocked the
0.4.0 alias names (`aispend`/`aireceipt` are too similar to the pre-existing
`ai-spend`/`ai-receipt` packages, which are not ours) — and the 0.4.0 readout
briefly pointed at the unpublished `aispend`. Hotfix:

- **`aibill`** alias package published (both `aibill` and `ai-bill` were
  free, so the similarity rule cannot bite): a 4-line wrapper over `runMain`.
  "Check your AI bill: `npx aibill`."
- Readout APPLY step and README now say `npx aibill apply` / `npx aibill`.

## 0.4.0 — 2026-07-05 (cli/core/report only — alias packages never published)

- **`apply` command** — short form of `apply-artifact`.
- `runMain()` exported from the CLI so alias bins run the exact same
  entrypoint. CI smoke-tests the alias bin against the built CLI.

## 0.3.0 — 2026-07-04

**Subscription-first.** The launch audience is engineers on Claude Max /
ChatGPT plans — for them the dollars are counterfactual (they pay flat), so
the readout now leads with what the plan buys, not what the tokens would cost.

- **Value-led header** for detected subscription users: `COVERED BY Claude
  Max 5x ($100/mo) — you're getting ~10.6× what you pay`, with DIAGNOSE
  reframed as "what your subscription actually buys you" and RECOMMEND as
  "frees up plan headroom".
- **By-project is the default table for local-log users** — "which project
  burns my plan" is the flagship question; `--group-by model` still available.
  Demo/connected modes keep by-model.
- **Hard limit-pressure evidence**: Claude Code records when extra-usage
  credits run out (`cachedExtraUsageDisabledReason`); the plan check now
  surfaces it — "your local config shows extra-usage credits exhausted — you
  ARE hitting your plan's limits" — turning the upgrade/trim advice from
  hypothesis into fact.

## 0.2.2 — 2026-07-04

Field-testing fixes: drill-downs answer one question; artifacts are usable in
the terminal.

- **Explicit `--group-by` renders a focused view** — headline, the requested
  table, its definition, and the data window ("window: 14 days of data
  (2026-05-21 → 2026-07-04)") — instead of repeating the entire four-stage
  readout around one table.
- **`apply-artifact` prints the paste-ready prompt inline** ("copy everything
  below into Claude Code / Codex") instead of only listing file paths;
  `report` now ends with open/read hints (`open report.html`, `less
  report.md`).
- Fixed a 0.2.1 regression: state persisted by `report`/`apply-artifact`
  (`local_logs` mode) no longer triggers the misleading "Ignored persisted
  sample/legacy state" warning on the next quickstart run.

## 0.2.1 — 2026-07-03

Field-testing fixes: the APPLY→VERIFY loop now works end-to-end for quickstart
users.

- **`report` and `apply-artifact` work right after a first run.** Both fell
  over with "No local spend state found — run scan --sample" for every npx
  quickstart user (the quickstart persists nothing, and suggesting sample data
  to a real-data user was the worst possible advice). They now fall back to
  the same live local-log read as the quickstart (never sample), persist it as
  `local_logs` state, and the empty-machine error says what to actually run.
- **Sub-$1/mo cuts collapse into one summary line** (still counted in plan
  math and included in the apply artifact) — no more near-duplicate noise.
- **By-project accuracy polish:** sessions launched from the home directory
  are labeled `(home)` instead of your username, and the project table states
  its definition ("project = the folder the session ran in").

## 0.2.0 — 2026-07-02

**The tool now knows who it's talking to: local plan detection + persona
framing.** Consumer subscriptions have no billing API — but the coding agents
already did their own OAuth and persist what they learned on disk, next to the
transcripts we already read.

- **Real plan detection** (`@agent-finops/core` `detectLocalPlans`): Claude
  Max/Pro tier from `~/.claude.json` (`oauthAccount.organizationRateLimitTier`
  etc.) and ChatGPT plan from `~/.codex/auth.json` (local id_token claims).
  Read-only, whitelisted fields only — token values are never read into
  results; no network, no account access.
- **Plan check speaks in facts, not guesses**: "you're on Claude Max 5x
  ($100/mo, detected locally): ~10.6× the plan price in usage" — and warns
  when projected usage runs past what the detected tier typically covers,
  with the honest ordering (trim context first, upgrade second).
- **Persona framing**: a PLAN line up front for subscription users; the
  headroom-not-cash caveat now keys off the *detected* plan; unknown
  tiers/plans are named honestly without invented prices.
- **`--plan <id>` override** for setups detection can't see
  (claude-max-5x | claude-max-20x | claude-pro | chatgpt-plus | chatgpt-pro);
  invalid ids list the valid ones. `doctor` reports detected plans.

## 0.1.5 — 2026-07-02

Field-testing fixes for the npx-first audience.

- **Every suggested command is `npx`-prefixed.** The APPLY step told npx users
  to run `ai-spend-agent apply-artifact` — a guaranteed "command not found"
  for anyone without a global install. All readout commands now work on both
  install paths (regression-tested: no bare `ai-spend-agent <cmd>` can ship).
- **Plan check answers "am I getting my money's worth?"** — when a plan covers
  your usage it now shows the value multiple ("You're getting ~5× the plan
  price in usage").
- **Honest savings framing on flat-price plans.** When a subscription covers
  the usage, the cut list says so: cuts buy rate-limit headroom and faster
  sessions, not cash — they become cash the day you pay per token.
- Dead-context MCP hint no longer points at `connect` (which cannot size MCP
  token weight); the honest lever is removing unused servers from `.mcp.json`.

## 0.1.4 — 2026-07-02

Readability + accuracy release from first real-user field testing. No new
commands.

### The readout is now the loop the product sells
- The terminal summary is structured as four numbered stages — **1 · DIAGNOSE**
  (spend, dead context, plan check, breakdown table) → **2 · RECOMMEND**
  (ranked cuts) → **3 · APPLY** (`apply-artifact`: a ready-to-paste prompt for
  your coding agent) → **4 · VERIFY** (re-run / `watch` deltas, then optionally
  connect verified billing). Apply and Verify existed but were invisible on the
  first-run path.

### Accuracy for coding-agent data
- **No more "cache repeated calls" advice for interactive sessions.** Local
  agent-log records are day-level session aggregates sharing one operation
  label; that is aggregation, not repetition, so the result-cache cut (and the
  matching report recommendation) no longer fires on them.
- **Session aggregates are called what they are.** Headline and cut-list
  grounding lines say "session-days", not "calls", for local-log data; the
  context-trim cut for coding agents now names the real levers (dead context,
  lean CLAUDE.md/AGENTS.md, no whole-directory context pulls).
- **Every monthly projection states its basis.** Plan-check headlines say
  "projected from N active days" so they can't be mistaken for the calendar-
  window projection shown in the cut list.
- **Subscription transparency.** The plan check now states it compares
  published list prices and that the tool never sees or connects to your
  subscription account (subscriptions have no billing API — that's why local
  logs are the source). Tiny real amounts render as `<$0.01`, not `$0.00`.

## 0.1.3 — 2026-07-02

Launch-hardening release: precision, reliability, and safety fixes ahead of
the public launch. No new commands.

### Honest numbers
- **Removed all undocumented savings multipliers.** Every "estimated
  savings/impact" figure now derives from documented, round planning ratios in
  `analyze.ts` (`impactRatios`), aligned with the per-model economics already
  documented in `cutList.ts`. Headline effect: workflow-watch savings are now
  `spend × 0.20` (was an unexplained `× 0.236875`).
- **Completeness labels are derived, never hardcoded.** A provider result is
  labeled by the weakest cost-bearing record it contains: GitHub Copilot seat
  reconciliation and the beta Cursor connector now report `estimated` (they
  were wrongly stamped `verified`). README updated to match.
- **Sample dead-context never appears on a real readout.** The illustrative
  "29 of 38 tools dead" card is demo-mode only; a real readout with a clean
  setup gets an honest "none found" line instead.

### Reliability
- **Scans no longer crash on messy filesystems.** Dangling symlinks,
  permission-denied directories, and unreadable files are skipped and reported
  (`unreadablePaths`) instead of rejecting the whole scan; the CLI entrypoint
  now prints a friendly, secret-redacted error instead of a raw stack trace.
- **Provider fetches retry transient failures.** 429/5xx responses are retried
  with `retry-after` honored; a mid-pagination or mid-date-range failure
  returns the pages already fetched with an explicit QA note instead of
  discarding everything.
- **Response-drift QA is now meaningful for all four providers.** Known-field
  maps added for Anthropic (cost + Claude Code), GitHub Copilot (metrics +
  seats), and Cursor — legitimate fields no longer flood
  `provider-records.json` with thousands of false "drift" entries.
- **`audit-log.json` is capped** at the last 500 events (same pattern as
  watch history).

### Safety
- **MCP `scan_ai_spend` now enforces the same unsafe-root guard as the CLI**
  (shared `@agent-finops/core` implementation): scans of `~`, `/`, ancestors
  of home, and system directories are refused on every surface.
- **Secret redaction widened** beyond `sk-*`: GitHub tokens (`ghp_`,
  `github_pat_`, `gho_`…), JWTs, Google `AIza…`, Slack `xox…`, AWS `AKIA…`,
  GitLab/npm tokens, and any `*_KEY`/`*_TOKEN`/`*_SECRET`-style assignment are
  now redacted in discovery evidence, persisted state, and CLI error output.

### Release engineering
- **CI added** (GitHub Actions): typecheck, 166-test suite, build, and a
  built-bin smoke test on every push/PR, plus a waitlist-app build and
  `npm audit` job.
- **`prepack` build hooks** in all publishable packages — `npm publish` can no
  longer ship a stale `dist/`.
- **`engines.node >= 22`** declared in every published package (not just the
  CLI). Unused `picocolors` dependency dropped from the CLI. Duplicate
  `--group-by` parser branch removed; `--confidence` now rejects
  non-numeric/out-of-range values instead of rendering `NaN%`.

## 0.1.2 — 2026-06-29 (git only, never published to npm)

- Record-level savings dedup (`savingsMath: "deduplicated"`) so overlapping
  cut-list items no longer double-count the same spend.
- Persisted data-mode tagging + DATA MODE banner: prior `scan --sample` state
  can never be re-served as if it were real or connected data.
- `reset` command, launch-grade `doctor` diagnostics, symlink-safe bin
  detection, runtime Node >= 22 guard.
- Dead-context pricing made count-led and measured-only (documented accuracy
  contract).

## 0.1.1 — 2026-06-15

- Initial public release on npm: instant zero-key demo, Claude Code / Codex
  local-log ingestion, OpenAI/Anthropic/Copilot/Cursor connectors, ranked cut
  list, AI Receipt SVG report card, MCP server (unpublished), waitlist app.
- Fixed npm-installed CLI not being runnable (stale `dist/` in the published
  tarball).

## 0.1.0 — 2026-06-14

- Internal pre-release of the local-first CLI.
