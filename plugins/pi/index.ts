import { register } from './tracker.mjs'

export default function diffReplay(pi: Parameters<typeof register>[0]) {
  register(pi, 'pi')
}
