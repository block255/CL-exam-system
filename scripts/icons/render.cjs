/**
 * 把 SVG 渲染成多尺寸 PNG，并组装成 .ico（Windows 图标容器）。
 *
 * **必须在工作区外运行**（Chromium 初始化会因工作区 ACL 崩掉），由 `make_icons.ps1`
 * 复制到 `D:\Hust-CL-Exam-System\run\icon-gen\` 再启动。
 *
 * 用法（Electron 会把第一个参数当 app 目录）：
 *   electron.exe <this dir> --svg=<a.svg> --out=<out dir> --sizes=16,24,32,48,64,128,256
 *
 * 产物：<out>\<name>-<size>.png、<out>\<name>.ico、<out>\<name>-512.png
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

app.disableHardwareAcceleration()

function argOf(name, fallback) {
  const hit = process.argv.find((arg) => arg.startsWith(`--${name}=`))
  return hit === undefined ? fallback : hit.slice(name.length + 3)
}

const SVG = argOf('svg', '')
const OUT = argOf('out', path.join(__dirname, 'out'))
const SIZES = argOf('sizes', '16,24,32,48,64,128,256')
  .split(',')
  .map((n) => Number(n.trim()))
  .filter((n) => Number.isInteger(n) && n >= 16 && n <= 1024)

function fail(message) {
  console.error(`[icons] ${message}`)
  app.exit(1)
}

if (SVG === '' || !fs.existsSync(SVG)) fail(`找不到 SVG：${SVG}`)
fs.mkdirSync(OUT, { recursive: true })
// Chromium 的 profile 目录必须在 ready 之前定下来，且不能落在工作区里
app.setPath('userData', path.join(OUT, '.userdata-' + process.pid))
const name = path.basename(SVG, path.extname(SVG))

/** 一页只放一张图，尺寸就是窗口尺寸；透明底，圆角外是透明的 */
function page(size) {
  const href = pathToFileURL(SVG).href
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent;overflow:hidden}
    img{display:block;width:${size}px;height:${size}px}
  </style></head><body><img id="icon" src="${href}"></body></html>`
}

/**
 * 只开一个窗口，靠改窗口尺寸 + 改 img 尺寸来出各个大小。
 * 每次新建窗口在 offscreen + transparent 下第二次加载会 ERR_FAILED（实测），所以复用。
 */
async function renderSize(win, size) {
  win.setContentSize(size, size)
  await win.webContents.executeJavaScript(`(() => {
    const img = document.getElementById('icon')
    img.style.width = '${size}px'
    img.style.height = '${size}px'
  })()`)
  await new Promise((resolve) => setTimeout(resolve, 120))
  let image = await win.webContents.capturePage()
  // 窗口尺寸偶尔会差 1 px（DPI 取整）；按目标尺寸再裁一次，保证 ICO 目录表不说谎
  const actual = image.getSize()
  if (actual.width !== size || actual.height !== size) {
    image = image.resize({ width: size, height: size, quality: 'best' })
  }
  const png = image.toPNG()
  if (png.length === 0) throw new Error(`尺寸 ${size} 渲染出空图`)
  return { size, png }
}

function createWindow() {
  return new BrowserWindow({
    width: 256,
    height: 256,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    useContentSize: true,
    webPreferences: { offscreen: true, sandbox: false, contextIsolation: true },
  })
}

/** ICO 容器：6 字节头 + N×16 字节目录 + PNG 原始字节（Vista+ 支持 PNG 负载） */
function buildIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)

  const entries = []
  let offset = 6 + images.length * 16
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    entries.push(entry)
  }

  return Buffer.concat([header, ...entries, ...images.map((item) => item.png)])
}

app.whenReady().then(async () => {
  try {
    const win = createWindow()
    const htmlPath = path.join(OUT, 'page.html')
    fs.writeFileSync(htmlPath, page(256), 'utf8')
    await win.loadFile(htmlPath)
    // 等 SVG 真的解码完成；读不到就当失败，不要拿一张空白图凑数
    let ready = false
    for (let i = 0; i < 40 && !ready; i += 1) {
      ready = await win.webContents.executeJavaScript(
        'Boolean(document.images[0] && document.images[0].complete && document.images[0].naturalWidth > 0)',
      )
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (!ready) throw new Error(`SVG 没加载出来（${SVG}）`)

    const images = []
    for (const size of SIZES) {
      const { png } = await renderSize(win, size)
      fs.writeFileSync(path.join(OUT, `${name}-${size}.png`), png)
      images.push({ size, png })
    }
    fs.writeFileSync(path.join(OUT, `${name}.ico`), buildIco(images))
    // 512 只做 PNG（ICO 上限 256），给安装器、文档、商店用
    const big = await renderSize(win, 512)
    fs.writeFileSync(path.join(OUT, `${name}-512.png`), big.png)
    win.destroy()
    console.log(`[icons] ${name}: ${SIZES.join('/')} → ${path.join(OUT, name + '.ico')}`)
    app.exit(0)
  } catch (err) {
    fail(err && err.stack ? err.stack : String(err))
  }
})
