//where the app finds the WearCast API, but they need to be added first before publishing the app
export const WEARCAST_API_URL = '';


export const WEARCAST_APP_TOKEN = '';

export const hasBuiltInService = () => /^https:\/\//.test(WEARCAST_API_URL);

//time limits
export const OUTFIT_DEADLINE_MS = 20000;
export const AI_CALL_TIMEOUT_MS = 10000; 
