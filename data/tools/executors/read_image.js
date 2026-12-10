import { openSync, closeSync, fstatSync, readSync } from 'node:fs'
import { basename } from 'node:path'
import { resolvePath } from './_resolve.js'

const MAX_BYTES = 8 * 1024 * 1024
const MAX_BATCH_BYTES = 12 * 1024 * 1024
const MAX_IMAGES = 4

function imageType(data) {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  throw new Error('图片格式不受支持；支持 PNG、JPEG、GIF 和 WebP')
}

function readImage(filePath, ctx, remainingBytes) {
  ctx.signal?.throwIfAborted()
  const resolved = resolvePath(filePath, ctx)
  const fd = openSync(resolved, 'r')
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error('filePath 必须指向图片文件')
    if (!stat.size || stat.size > MAX_BYTES) throw new Error('图片必须非空且不超过 8 MiB')
    if (stat.size > remainingBytes) throw new Error('同批图片合计不能超过 12 MiB')
    const buffer = Buffer.alloc(Math.min(stat.size + 1, MAX_BYTES + 1))
    let size = 0, read = 0
    do { read = readSync(fd, buffer, size, buffer.length - size, null); size += read }
    while (read && size < buffer.length)
    if (size !== stat.size) throw new Error('图片读取期间发生变化，请重新读取')
    ctx.signal?.throwIfAborted()
    const data = buffer.subarray(0, size)
    return { name: basename(resolved), mimeType: imageType(data), data }
  } finally { closeSync(fd) }
}

function requestedPaths(args) {
  if (args.filePaths === undefined) {
    if (!args.filePath?.trim()) throw new Error('请提供 filePath 或 filePaths')
    return [args.filePath]
  }
  if (args.filePath !== undefined) throw new Error('filePath 和 filePaths 不能同时提供')
  let paths
  try { paths = JSON.parse(args.filePaths) }
  catch { throw new Error('filePaths 必须是图片路径数组') }
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > MAX_IMAGES ||
    paths.some(path => typeof path !== 'string' || !path.trim())) {
    throw new Error('filePaths 必须包含 1–4 个非空图片路径')
  }
  return paths
}

export default async function (args, ctx) {
  const paths = requestedPaths(args)
  const batch = args.filePaths !== undefined
  let remainingBytes = MAX_BATCH_BYTES
  const inlineImages = paths.map((filePath, index) => {
    try {
      const { name, mimeType, data } = readImage(filePath, ctx, remainingBytes)
      remainingBytes -= data.length
      return { name, mimeType, data: data.toString('base64') }
    } catch (error) {
      if (!batch || ctx.signal?.aborted) throw error
      throw new Error(`第 ${index + 1} 张 ${JSON.stringify(filePath)} 读取失败：${error.message}`, { cause: error })
    }
  })
  const result = batch
    ? `已按顺序读取 ${paths.length} 张图片：\n${paths.map((filePath, index) => `${index + 1}. ${JSON.stringify(filePath)}`).join('\n')}`
    : `已读取图片：${inlineImages[0].name}。`
  return { result, inlineImages }
}
