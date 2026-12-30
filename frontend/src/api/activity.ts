import type { ActivityView, ActivityWindow } from '../../../shared/activity'
import { apiFetch } from './client'

export interface ActivityApi {
  /** The record for a window; with `after`, only from the point that holds that moment. */
  activity(window: ActivityWindow, after?: number): Promise<ActivityView>
}

export const activityApi: ActivityApi = {
  activity: (window, after) => apiFetch<ActivityView>(`/api/activity?window=${window}${after === undefined ? '' : `&after=${after}`}`),
}
