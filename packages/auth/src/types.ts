/** Shared types for the auth package: email, config and helpers. */

export interface EmailMessage {
    to: string;
    subject: string;
    html: string;
    text: string;
}

/** Where auth and invite emails go. Local uses log; hosted can add Resend/SMTP. */
export interface EmailService {
    send(message: EmailMessage): Promise<void>;
}

export interface SocialCredentials {
    client_id?: string;
    client_secret?: string;
}

/** The settings `newAuth` needs; matches `Settings` from @akoso/config structurally. */
export interface AuthConfig {
    server?: {
        base_url?: string;
        trusted_origins?: string[];
    };
    auth?: {
        local_bypass?: boolean;
        secret?: string;
        google?: SocialCredentials;
        github?: SocialCredentials;
    };
}

/** Names used for cookies and the app, passed from apps/server/src/project.ts. */
export interface AuthProject {
    name: string;
    cookieName: string;
    cookiePrefix?: string;
}

export interface LogEmailOptions {
    log?: { info: (obj: unknown, msg?: string) => void };
    /** CLI print callback; receives the readable message including links. */
    print?: (message: string) => void;
}
