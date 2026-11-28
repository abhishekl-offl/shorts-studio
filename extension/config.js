// Where Shorts Studio listens. This is the only address the clip saver ever talks to.
// The manifest names the same address three times (host_permissions and the two match lists): keep them equal.
const SS_SERVER = 'http://127.0.0.1:4777';

// Sites where the S key and the small "Save clip" tab are on. Anywhere else the clip saver stays out of the way
// until its toolbar button is pressed (so it also suits your everyday Chrome).
const SS_VIDEO_SITES = /(^|\.)(instagram\.com|tiktok\.com|youtube\.com|x\.com|twitter\.com|facebook\.com|reddit\.com)$/i;
