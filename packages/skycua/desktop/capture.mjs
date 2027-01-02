// Electron returns the primary display in logical points; action coordinates
// refer to the actual encoded screenshot, which may be scaled on Retina.
export async function capture(desktopCapturer, display) {
  const { width, height } = display.size
  const scale = Math.min(display.scaleFactor || 1, Math.sqrt(2073600 / (width * height)))
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
  })
  const image = sources.find(item => item.display_id === String(display.id))?.thumbnail
  if (!image || image.isEmpty()) throw Error('Primary screen capture unavailable')
  const data = image.toPNG()
  return { ...image.getSize(), encoding: 'png', data }
}
