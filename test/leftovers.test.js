import test from 'node:test'
import assert from 'node:assert/strict'
import { isEmptyLeftover, titleStageIds } from '../lib/leftovers.js'

const stage = (id, title) => ({ id, title })

test('only explicit empty placeholders and legacy advisory are removed', () => {
  for (const value of [null, undefined, '', '  ', '无', '无遗留问题。', '无。 ', ' No Leftovers.  ', '没有遗留事项！', 'NONE.', 'No Leftovers', 'n/a', '多个阶段共享同一工作目录并行修改，请审查最终 diff。']) assert.equal(isEmptyLeftover(value), true, String(value))
})

test('real issues and phrases beginning with 无 remain visible', () => {
  for (const value of ['无法连接数据库', '无权限保存订单', '没有遗留问题，但仍需复核', 'none available: offline', 'N/A because checks failed', '多个阶段共享同一工作目录并行修改，请审查最终 diff；发现冲突']) assert.equal(isEmptyLeftover(value), false, value)
})

test('the bare-id rule needs a hyphen and a digit: common technical words stay untouched', () => {
  const stages = [
    stage('e2e', '端到端测试'),
    stage('i18n', '国际化'),
    stage('follow-up', '后续'),
    stage('read-only', '只读审查'),
    stage('api-v2', '接口第二版'),
  ]
  assert.equal(titleStageIds('e2e 测试未覆盖结账流程', stages), 'e2e 测试未覆盖结账流程')
  assert.equal(titleStageIds('缺 i18n 文案', stages), '缺 i18n 文案')
  assert.equal(titleStageIds('follow-up 待处理; read-only 模式', stages), 'follow-up 待处理; read-only 模式')
  // Explicit stage contexts and quotes still replace them.
  assert.equal(titleStageIds('阶段 e2e 未通过', stages), '阶段「端到端测试」未通过')
  assert.equal(titleStageIds('see "i18n" for details', stages), 'see 「国际化」 for details')
  // A hyphen-plus-digit id is unambiguous enough for the bare rule.
  assert.equal(titleStageIds('缺 api-v2 的契约', stages), '缺 「接口第二版」 的契约')
  assert.equal(titleStageIds('src/api-v2.js and forge:api-v2 stay', stages), 'src/api-v2.js and forge:api-v2 stay')
})

test('ids are replaced in one pass, so a title naming another id is not rewritten again', () => {
  const stages = [stage('impl-cart', '接入 cart-api'), stage('cart-api', '购物车接口')]
  assert.equal(titleStageIds('阶段 impl-cart 失败', stages), '阶段「接入 cart-api」失败')
  assert.equal(titleStageIds('阶段 "impl-cart" 失败', stages), '阶段「接入 cart-api」失败')
})
