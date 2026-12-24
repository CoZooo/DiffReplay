import { register } from './tracker.mjs'

export default function diffReplay(omp: Parameters<typeof register>[0]) {
  register(omp, 'omp')
}
