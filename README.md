# ConnectWise Ticket Status

An Orca plugin that puts the focused workspace's ConnectWise PSA ticket in Orca's status bar:

```
#7654321 · Developing · 1h
```

Hover for the summary and company, your time on the ticket today and in total, and how long
agents have been working in this workspace since your last time entry. Click to open the ticket
in ConnectWise.

## How it decides

| Shown | Where it comes from |
| --- | --- |
| Ticket | A ticket pinned to the workspace in the panel, else a workspace name that starts with the ticket number (`7654321 Printer queue…`), else a `ticket/<id>` or `<id>-…` branch. No ticket: the item hides. |
| Status, summary, company | `GET /service/tickets/{id}`, falling back to `/project/tickets/{id}`. |
| Your time today and total | Your own time entries on the ticket (`/time/entries`, filtered to your member identifier). "Today" is from local midnight. |
| Agent work since last entry | Orca's agent status events: wall-clock time any agent in the workspace was `working`, after the end of your latest time entry on the ticket. Overlapping agents count once. Only counted while Orca runs with the plugin enabled; kept 45 days. A run still open when Orca closed ends at the plugin's last heartbeat; one whose workspace no longer has a working agent ends at the next minute's check. |

A number that is not a ticket (a workspace called `2026 roadmap`) hides the item rather than
showing an error.

ConnectWise is re-read at the refresh interval (default 2 minutes). Agent minutes update every
minute and on each agent status change. The plugin only reads from ConnectWise.

## Install

**In Orca:** open **Settings → Plugins**, choose **Add plugin → From a Git URL…**, paste
`https://github.com/MWG-Logan/orca-cw-ticket-status` into **Repository URL** and click
**Install**. Orca shows what the plugin can access; click **Enable plugin** to turn it on.

**From a terminal:**

```sh
orca plugin install MWG-Logan/orca-cw-ticket-status
```

It stops to show what the plugin can access and prints the command to approve it; run that.

## Update

When a new release is out, its row under **Settings → Plugins** says *update available*: click
**Update** on it. From a terminal:

```sh
orca plugin update mwg-logan.cw-ticket-status
```

## Log time

**Log time** in the panel (or **ConnectWise: Log time on this workspace's ticket** from the
command palette) starts an agent in a new terminal of the focused workspace and sends it:

```
/timesheet ticket 7654321
```

The agent does the work: it finds what you did on the ticket since your last time entry, drafts
the entries and posts them once you approve. The plugin itself never writes to ConnectWise, so
how time gets logged stays in your agent's skill. That default prompt expects a `/timesheet`
skill with a ticket mode. If you use something else, change **Log time prompt** (`{ticket}`
becomes the ticket number) and **Agent for Log time** under Settings → Plugins → ConnectWise
Ticket Status.

## Setup (each person)

1. In ConnectWise, open **My Account → API Keys** and add a key. Your security role has to allow
   it; if the tab is missing, ask your ConnectWise admin.
2. Get your organization's ConnectWise client ID (see [Client ID](#client-id)); one person
   registers it once for everyone.
3. In Orca, open the **ConnectWise** panel in the right sidebar. Enter the company ID (what you
   type on the ConnectWise login page), the client ID, your member identifier (your ConnectWise
   username) and both keys, then **Test and save**.

Until setup is done, the status bar shows **ConnectWise: set up** in every workspace, and the
first start shows a notification pointing at the panel. Orca gives plugins no way to open their
own panel from the status bar, so clicking the item shows that notification again.

The keys are tested before they are kept: first by looking up your member record, or, if your
role cannot read members, by reading your own time entries (the identifier is then unchecked).
They are then stored in the plugin's encrypted secrets (the OS
key store). They are never written to settings or files. Each person's key acts as them, so the
plugin sees only what their security role allows.

Region and on-premises sites: change **API base URL** and **Web URL** under Settings → Plugins →
ConnectWise Ticket Status.

## Client ID

ConnectWise requires a `clientId` header on every REST call. It identifies the organization's
developer registration (one per organization, from developer.connectwise.com), not a user, and is
not a secret, but it ties every call to your organization's integration, so it has no default:
each organization registers its own at developer.connectwise.com and enters it in the panel.

## Develop

```sh
orca plugin test .          # src/*.test.ts(x): logic, worker over a mock host, panel
orca plugin check .         # renders the panel per src/panel.check.ts scenario
npx -p typescript tsc -p .  # type-check against .orca/types (orca plugin types . writes them)
orca plugin dev watch .     # load your working copy into Orca with hot reload
```

| File | Holds |
| --- | --- |
| `src/worker.ts` | Status bar item, events, commands (including Log time), panel requests |
| `src/cw.ts` | Read-only ConnectWise REST client |
| `src/agentTime.ts` | Agent working intervals and their union |
| `src/ticket.ts` | Workspace → ticket mapping |
| `src/panel.tsx` | Setup, per-workspace ticket pin and the Log time button |
| `src/opener.ts` | Opens the ticket link from the worker (Orca's `shell.openExternal` is panel-only) |

## License

MIT. See [LICENSE](LICENSE).
