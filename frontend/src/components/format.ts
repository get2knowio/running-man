export const formatTime = (ms: number) => new Date(ms).toLocaleString()

export const shortImageId = (id: string) => id.replace(/^sha256:/, '').slice(0, 12)
