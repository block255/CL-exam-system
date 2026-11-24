import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostFailureFrom } from '../src/build.ts'

test('容器宿主自己失败：认成环境错误，不让学生背锅', () => {
  const create = hostFailureFrom('runner-host: CreateProcess failed (GetLastError=2)\n')
  assert.ok(create !== undefined)
  assert.match(create, /CreateProcess failed/)

  const missing = hostFailureFrom(
    "runner-host: 容器 profile 'hust-exam-runner' 不存在（运行期不现场创建；先跑预检）\n",
  )
  assert.ok(missing !== undefined)
  assert.match(missing, /profile/)
})

test('容器里的 TEMP 不可写：gcc 的临时报错也算环境错误', () => {
  const line =
    'Cannot create temporary file in C:\\Users\\x\\AppData\\Local\\Packages\\hust-exam-runner\\AC\\Temp\\: Permission denied'
  const found = hostFailureFrom(`${line}\n`)
  assert.equal(found, line)
})

test('普通编译错误不算环境错误', () => {
  const stderr = [
    "main.c:37:1: error: unknown type name 'this'",
    'main.c:37:9: error: expected expression before \'not\'',
    'compilation terminated.',
    '',
  ].join('\n')
  assert.equal(hostFailureFrom(stderr), undefined)
})

test('学生程序自己打印 runner-host: 不算环境错误（只认行首）', () => {
  assert.equal(hostFailureFrom('hint: runner-host: is a good name\n'), undefined)
})
