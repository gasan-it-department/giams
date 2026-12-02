import { useNavigate } from 'react-router-dom'
import type { FilledForm } from '@/lib/excelForms'

/**
 * Hands a filled form (a JEV, a book, the trial balance) to the spreadsheet
 * editor, which opens it straight away: change what needs changing, then
 * print or save a copy. Held in memory only, for the one trip, with the way
 * back to the page it came from.
 */

export interface WayBack {
  label: string
  path: string
}

let pending: { form: FilledForm; back: WayBack } | null = null

export function takeHandedForm(): { form: FilledForm; back: WayBack } | null {
  const handed = pending
  pending = null
  return handed
}

/** Builds the form, then opens it in Spreadsheets. */
export function useEditInSpreadsheet(): (build: () => Promise<FilledForm>, back: WayBack) => Promise<void> {
  const navigate = useNavigate()
  return async (build, back) => {
    pending = { form: await build(), back }
    navigate('/spreadsheets')
  }
}
