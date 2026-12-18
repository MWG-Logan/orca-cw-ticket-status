// The ConnectWise panel: first-run setup (company, member, API keys) and which ticket the
// focused workspace is for. The worker does every ConnectWise call; this only asks it.
import {
  atom,
  Button,
  Callout,
  Card,
  Field,
  Input,
  KeyValue,
  plugin,
  read,
  Row,
  set,
  shell,
  Skeleton,
  Stack,
  Text,
  type PanelContext,
  type SetupState
} from 'orca'
import './protocol'
import { parseTicketInput } from './ticket'

const state = atom<SetupState | null>(null)
const companyId = atom('')
const clientId = atom('')
const memberIdentifier = atom('')
const publicKey = atom('')
const privateKey = atom('')
const ticketDraft = atom('')
const editing = atom(false)
const busy = atom(false)
const message = atom<{ tone: 'success' | 'danger'; text: string } | null>(null)

function load(next: SetupState): void {
  set(state, next)
  set(companyId, next.companyId)
  set(clientId, next.clientId)
  set(memberIdentifier, next.memberIdentifier)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('setup.changed', load))
  void plugin.request('setup.get').then(load)
}

async function save(): Promise<void> {
  set(busy, true)
  set(message, null)
  try {
    const answer = await plugin.request(
      'setup.save',
      {
        companyId: read(companyId),
        clientId: read(clientId),
        memberIdentifier: read(memberIdentifier),
        publicKey: read(publicKey) || undefined,
        privateKey: read(privateKey) || undefined
      },
      { timeoutMs: 60000 }
    )
    set(message, { tone: answer.ok ? 'success' : 'danger', text: answer.message })
    if (answer.ok) {
      set(publicKey, '')
      set(privateKey, '')
      set(editing, false)
    }
  } finally {
    set(busy, false)
  }
}

async function disconnect(): Promise<void> {
  await plugin.request('setup.disconnect')
  set(message, null)
  set(editing, true)
}

async function logTime(): Promise<void> {
  set(busy, true)
  set(message, null)
  try {
    const answer = await plugin.request('ticket.logTime', undefined, { timeoutMs: 30000 })
    set(message, { tone: answer.ok ? 'success' : 'danger', text: answer.message })
  } catch (error) {
    set(message, { tone: 'danger', text: (error as Error).message })
  } finally {
    set(busy, false)
  }
}

async function pinTicket(): Promise<void> {
  const id = parseTicketInput(read(ticketDraft))
  if (id === null) {
    set(message, { tone: 'danger', text: 'Type a ticket number, such as 7654321.' })
    return
  }
  set(message, null)
  await plugin.request('ticket.setOverride', { ticketId: id })
  set(ticketDraft, '')
}

function SetupForm({ current }: { current: SetupState }) {
  const keysHint = current.hasKeys ? 'Leave blank to keep the stored key' : undefined
  return (
    <Stack gap="md">
      {current.configured ? null : (
        <Callout tone="accent" title="Connect to ConnectWise" icon="plug">
          <Text>
            In ConnectWise, open My Account, then the API Keys tab, and add a key. Paste both halves
            here. They are kept in Orca's encrypted store and only used to read your tickets and time.
          </Text>
        </Callout>
      )}
      {current.keyProtection === 'unavailable' ? (
        <Callout tone="danger" title="No secure key store">
          <Text>Orca cannot encrypt secrets on this machine, so keys cannot be saved.</Text>
        </Callout>
      ) : null}
      <Input label="Company ID" placeholder="What you type on the ConnectWise login page" value={read(companyId)} onChange={(v) => set(companyId, v)} />
      <Input
        label="Client ID"
        placeholder="Your organization's, from developer.connectwise.com"
        value={read(clientId)}
        onChange={(v) => set(clientId, v)}
      />
      <Input
        label="Member identifier"
        placeholder="Your ConnectWise username"
        value={read(memberIdentifier)}
        onChange={(v) => set(memberIdentifier, v)}
      />
      <Input
        label="Public key"
        type="password"
        placeholder={keysHint}
        value={read(publicKey)}
        onChange={(v) => set(publicKey, v)}
      />
      <Input
        label="Private key"
        type="password"
        placeholder={keysHint}
        value={read(privateKey)}
        onChange={(v) => set(privateKey, v)}
        onSubmit={() => void save()}
      />
      <Row gap="xs">
        <Button tone="accent" icon="check" disabled={read(busy)} onPress={save}>
          {read(busy) ? 'Testing…' : 'Test and save'}
        </Button>
        {current.configured ? (
          <Button variant="ghost" onPress={() => set(editing, false)}>
            Cancel
          </Button>
        ) : null}
      </Row>
    </Stack>
  )
}

function Connected({ current }: { current: SetupState }) {
  return (
    <Card title="Connected">
      <Stack gap="sm">
        <KeyValue
          items={[
            { label: 'Company', value: current.companyId },
            { label: 'Member', value: current.memberIdentifier }
          ]}
        />
        {current.lastError ? <Text tone="danger" size="sm">{current.lastError}</Text> : null}
        <Row gap="xs">
          <Button variant="outline" icon="edit" onPress={() => set(editing, true)}>
            Change
          </Button>
          <Button variant="ghost" tone="danger" icon="remove" onPress={disconnect}>
            Remove keys
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}

function WorkspaceTicket({ current }: { current: SetupState }) {
  const ws = current.workspace
  if (!ws) {
    return (
      <Card title="This workspace">
        <Text muted>No workspace is focused.</Text>
      </Card>
    )
  }
  const how =
    ws.source === 'override' ? 'Pinned here' : ws.source === 'workspace' ? 'From the workspace name or branch' : null
  return (
    <Card title="This workspace" description={ws.name}>
      <Stack gap="sm">
        {ws.ticketId === null ? (
          <Text muted>
            No ticket. Name the workspace starting with the ticket number, use a ticket/&lt;id&gt;
            branch, or pin one below.
          </Text>
        ) : (
          <Row gap="xs" justify="between">
            <Text weight="semibold">{`#${ws.ticketId}`}</Text>
            {how ? <Text muted size="sm">{how}</Text> : null}
          </Row>
        )}
        <Field label="Pin a ticket">
          <Row gap="xs">
            <Input
              label="Ticket number"
              labelHidden
              placeholder="7654321"
              value={read(ticketDraft)}
              onChange={(v) => set(ticketDraft, v)}
              onSubmit={() => void pinTicket()}
            />
            <Button variant="outline" onPress={pinTicket}>
              Pin
            </Button>
          </Row>
        </Field>
        <Row gap="xs">
          {ws.ticketId !== null ? (
            <Button tone="accent" icon="agent" disabled={read(busy)} onPress={logTime}>
              Log time
            </Button>
          ) : null}
          {ws.url ? (
            <Button icon="open-external" onPress={() => shell.openExternal(ws.url as string)}>
              Open in ConnectWise
            </Button>
          ) : null}
          {ws.source === 'override' ? (
            <Button variant="ghost" onPress={() => plugin.request('ticket.setOverride', { ticketId: null })}>
              Unpin
            </Button>
          ) : null}
        </Row>
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const current = read(state)
  if (!current) return <Skeleton lines={4} label="Loading ConnectWise settings" />
  const note = read(message)
  return (
    <Stack gap="md">
      {note ? (
        <Callout tone={note.tone}>
          <Text>{note.text}</Text>
        </Callout>
      ) : null}
      {current.configured && !read(editing) ? <Connected current={current} /> : <SetupForm current={current} />}
      <WorkspaceTicket current={current} />
    </Stack>
  )
}
