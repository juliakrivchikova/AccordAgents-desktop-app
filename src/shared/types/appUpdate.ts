/** The desktop's downloaded update, as the sidebar's Update button shows it. */
export interface AppUpdateState {
  /** The version downloaded and ready to install; absent while there is none
   *  (the button is hidden then). */
  version?: string;
  /** The restart for it is being prepared: the update service is asked for a
   *  newer release, or a newer one is downloading first. */
  preparing: boolean;
}
