// Deterministic stand-in for the DSH Host context a ForgeModeService sees:
// event bus, effects, optional services (ctx.get / ctx.inject), agents,
// tools, system prompt sections and a session projection that folds the
// fixture session log. It does not emulate Cordis lifecycle rules, turn
// scheduling or persistence; it only records what the plugin registers.
import { Session } from './session.mjs'

export function createSession(id, { origin = 'root', cwd, locale } = {}) {
  const session = Session.create(id)
  session.header = { id, origin, ...(cwd === undefined ? {} : { cwd }), ...(locale === undefined ? {} : { locale }) }
  session.openTurnStartSeq = null
  session.requestHeader = () => undefined
  return session
}

export function createAgent(id, options = {}) {
  const session = options.session ?? createSession(id, options)
  const agent = {
    id,
    session,
    options: { ...(options.agentOptions ?? {}) },
    steered: [],
    injected: [],
    steer(message) {
      if (agent.failSteer) throw new Error('steer failed')
      agent.steered.push(message)
    },
    inject(message) { agent.injected.push(message) },
  }
  return agent
}

/** A projection handle that folds each session's fixture log on read. */
export function createProjection(definition) {
  const folds = new WeakMap()
  return {
    stateOf(session) {
      let entry = folds.get(session)
      if (entry === undefined || entry.log !== session.log) {
        entry = { log: session.log, index: 0, state: definition.init() }
        folds.set(session, entry)
      }
      while (entry.index < session.log.length) entry.state = definition.apply(entry.state, session.log[entry.index++])
      return entry.state
    },
    dispose: async () => {},
  }
}

export function createHostContext({ services = {}, agents = [], projectionFailure } = {}) {
  const handlers = new Map()
  const effects = []
  const logs = { warn: [], error: [], info: [], debug: [] }
  const tools = []
  const sections = []
  const injections = []
  const liveAgents = new Map(agents.map(agent => [agent.id, agent]))
  const registered = []
  const effect = (callback, label) => {
    const disposer = callback()
    effects.push({ label, disposer })
    return disposer
  }
  const emit = (name, ...args) => (handlers.get(name) ?? []).map(handler => handler(...args))
  const publish = session => {
    session.publish = event => { emit('session/event', session, event) }
    return session
  }
  for (const agent of agents) publish(agent.session)
  const ctx = {
    logger: {
      warn: (...args) => { logs.warn.push(args) },
      error: (...args) => { logs.error.push(args) },
      info: (...args) => { logs.info.push(args) },
      debug: (...args) => { logs.debug.push(args) },
    },
    get: name => services[name],
    on(name, handler) {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(handler)
      return () => handlers.set(name, handlers.get(name).filter(item => item !== handler))
    },
    effect,
    inject(names, callback) {
      injections.push(names)
      if (names.some(name => services[name] === undefined)) return undefined
      const scope = { effect }
      for (const name of names) scope[name] = services[name]
      return callback(scope)
    },
    agents: {
      get: id => liveAgents.get(id),
      list: () => [...liveAgents.values()],
      turnBoundaryOf: session => ({ openTurnStartSeq: session.openTurnStartSeq ?? null }),
    },
    tools: services.tools ?? { register: (tool, options) => { tools.push({ tool, options }); return () => {} } },
    systemPrompt: { section: spec => { sections.push(spec); return () => {} } },
    sessionProjections: {
      register: async definition => {
        if (projectionFailure !== undefined) throw projectionFailure
        registered.push(definition)
        return createProjection(definition)
      },
    },
  }
  return {
    ctx,
    services,
    logs,
    tools,
    sections,
    effects,
    injections,
    handlers,
    projections: registered,
    emit,
    tool: name => tools.find(entry => entry.tool.name === name),
    addAgent(agent) {
      liveAgents.set(agent.id, agent)
      publish(agent.session)
      return agent
    },
    removeAgent(id) { liveAgents.delete(id) },
    /** Run the pre-step chain the way the Host does: plugin hook, then `next`. */
    async preStep(payload, next = async () => ({ kind: 'continue' })) {
      const hooks = handlers.get('agent/pre-step') ?? []
      const run = index => index < hooks.length ? hooks[index](payload, () => run(index + 1)) : next()
      return run(0)
    },
    async dispose() {
      for (const entry of effects.splice(0).reverse()) await entry.disposer?.()
    },
  }
}
