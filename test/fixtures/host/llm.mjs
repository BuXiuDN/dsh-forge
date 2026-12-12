// Only the message shape inspected by plugin unit tests.
export const createUserMessage = value => ({ role: 'user', ...value })
