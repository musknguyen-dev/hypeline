/**
 * Feature flags. User-created markets are on by default;
 * turn them off with VITE_CREATE_ENABLED=0 (and CREATE_ENABLED=0 on the server).
 */
export const CREATE_ENABLED = import.meta.env.VITE_CREATE_ENABLED !== "0";
