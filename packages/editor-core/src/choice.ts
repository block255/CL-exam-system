/**
 * 选择题选项的归约（纯函数）。
 *
 * 单选在界面上是 radio（互斥），但草稿里 `correct` 永远是数组：归约写错时，
 * 界面上看不出问题，只有导出校验才会喊「单选题只能有 1 个正确答案」
 * （2026-11-22 第三轮手测的真 bug：单选点 A→B→C 会存成 [0,1,2]）。
 *
 * 放在 editor-core 而不是组件里，是为了让"改前红"能写成单元测试——
 * editor-ui 没有测试环境。
 */

/**
 * 点选一个选项。
 * - 单选：**替换**成它（radio 语义；点已选中的不变）；
 * - 多选：在集合里切换。
 */
export function pickChoice(current: number[], index: number, multiple: boolean): number[] {
  if (!multiple) return [index]
  return current.includes(index)
    ? current.filter((item) => item !== index)
    : [...current, index].sort((a, b) => a - b)
}

/**
 * 选项数组改过之后修正确答案的下标。
 *
 * 删除某一项时必须给 `removedAt`：它后面的正确答案要整体前移一位，
 * 被删掉的那一项如果本来是正确答案也要去掉。只增/改名时不给，只挡越界。
 */
export function reconcileChoice(correct: number[], nextCount: number, removedAt?: number): number[] {
  let next = correct
  if (removedAt !== undefined) {
    next = correct.filter((index) => index !== removedAt).map((index) => (index > removedAt ? index - 1 : index))
  }
  return next.filter((index) => index >= 0 && index < nextCount)
}
