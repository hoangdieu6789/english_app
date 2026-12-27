import { renewSession } from "./http";
import { createMediaReload } from "./media-reload";

/** After a media error on stored audio: renew the session once and load it again
 * (lib/media-reload.ts). */
export const reloadAfterRenew = createMediaReload(renewSession);
