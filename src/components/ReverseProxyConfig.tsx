export const REVERSE_PROXY_PROTOCOL = import.meta.env.VITE_EWP_RP_PROTOCOL;
export const REVERSE_PROXY_DOMAIN = import.meta.env.VITE_EWP_RP_DOMAIN;
export const REVERSE_PROXY_PORT = import.meta.env.VITE_EWP_RP_PORT;
export const REVERSE_PROXY_URL = `${import.meta.env.VITE_EWP_RP_PROTOCOL}://${import.meta.env.VITE_EWP_RP_DOMAIN}:${import.meta.env.VITE_EWP_RP_PORT}`;

export const THIS_APP_PROTOCOL = import.meta.env.VITE_THIS_APP_PROTOCOL;
export const THIS_APP_DOMAIN = import.meta.env.VITE_THIS_APP_DOMAIN;
export const THIS_APP_PORT = import.meta.env.VITE_THIS_APP_PORT;
export const THIS_APP_URL = `${import.meta.env.VITE_THIS_APP_PROTOCOL}://${import.meta.env.VITE_THIS_APP_DOMAIN}:${import.meta.env.VITE_THIS_APP_PORT}`;