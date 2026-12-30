/** A sentence from the server in which `…` marks what is typed: shown as code, never as the marks. */
export const typed = (text: string) => text.split('`').map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))
