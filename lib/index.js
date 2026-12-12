/** @kfz/dsh-forge-mode — Host entry point. */
export const name = '@kfz/dsh-forge-mode'
export const inject = ['tools', 'systemPrompt', 'sessionProjections', 'agents']
export { ForgeModeService } from './service.js'
export { ForgeModeService as default } from './service.js'
