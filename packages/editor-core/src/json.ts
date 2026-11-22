/**
 * 序列化规则：三个产物共用一套（`产物与校验.md` §8）。
 *
 * 2 空格缩进、`\n` 换行、整数不带小数点、缺省字段不写（`undefined` 自动省略）。
 * 编码（UTF-8 无 BOM）与写盘由调用方负责：模型只产出字符串。
 */
export function serialize(value: unknown): string {
  return JSON.stringify(value, null, 2)
}
