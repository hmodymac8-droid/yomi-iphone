import { readFileSync } from 'fs'
import namesFile from '../../resources/content-filter.bin?asset'
import { unpackNames, type NameList } from '../core/contentFilter'

let list: NameList | null | undefined
/** The content filter's name list (tools/filter-build.ts), read once. Without it, genres alone decide. */
export function nameList(): NameList | null {
  if (list === undefined) {
    try {
      list = unpackNames(readFileSync(namesFile))
    } catch (e) {
      console.error('content filter: no name list', e)
      list = null
    }
  }
  return list
}
