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

export interface AuthUserSummary {
    id: string;
    name: string;
    email: string;
    role: string;
}

export interface CreateInviteInput {
    email: string;
    name?: string;
    admin?: boolean;
}

export interface CreatedInvite {
    email: string;
    name: string | null;
    admin: boolean;
    token: string;
    url: string;
    expiresAt: string;
    createdAt: string;
}

export interface PendingInvite {
    id: string;
    email: string;
    name: string | null;
    admin: boolean;
    expiresAt: string;
    createdAt: string;
}

export interface InviteInfo {
    email: string;
    name: string | null;
    admin: boolean;
    expiresAt: string;
}

export interface AcceptInviteInput {
    token: string;
    name?: string;
    password: string;
}

export interface PasswordResetLink {
    email: string;
    token: string;
    url: string;
    expiresAt: string;
}

export interface ResetTokenInfo {
    email: string;
    name: string;
    expiresAt: string;
}

export interface SetupStatus {
    needsSetup: boolean;
    hasUsers: boolean;
    loopback: boolean;
    codeRequired: boolean;
}

export interface SetupInput {
    name: string;
    email: string;
    password: string;
    code?: string;
}

export interface CreateApiKeyInput {
    name?: string;
    userId?: string;
    email?: string;
}

export interface CreatedApiKey {
    id: string;
    name: string | null;
    key: string;
    start: string | null;
    prefix: string | null;
    createdAt: string;
}

export interface ApiKeySummary {
    id: string;
    name: string | null;
    userId: string;
    userName: string | null;
    userEmail: string | null;
    start: string | null;
    prefix: string | null;
    createdAt: string;
    lastRequest: string | null;
    enabled: boolean;
    expiresAt: string | null;
}

export interface UpdateProfileInput {
    name: string;
}

export interface ChangePasswordInput {
    currentPassword: string;
    newPassword: string;
}

export interface AuthAdmin {
    session(headers: Headers): Promise<AuthUserSummary | null>;
    verifyApiKey(key: string): Promise<AuthUserSummary | null>;

    userCount(): number;
    needsSetup(): boolean;
    users(): AuthUserSummary[];
    user(id: string): AuthUserSummary | null;
    userByEmail(email: string): AuthUserSummary | null;
    removeUser(emailOrId: string): Promise<boolean>;
    /** Change a user's display name. */
    updateProfile(userId: string, input: UpdateProfileInput): Promise<AuthUserSummary>;
    /** Change your own password; signs out the user's other sessions (all but the one in `headers`). */
    changePassword(userId: string, input: ChangePasswordInput, headers?: Headers): Promise<void>;

    createInvite(input: CreateInviteInput): Promise<CreatedInvite>;
    pendingInvites(): PendingInvite[];
    inviteInfo(token: string): Promise<InviteInfo | null>;
    acceptInvite(input: AcceptInviteInput): Promise<AuthUserSummary>;

    createPasswordResetToken(email: string): Promise<PasswordResetLink>;
    resetTokenInfo(token: string): Promise<ResetTokenInfo | null>;
    consumePasswordResetToken(token: string, password: string): Promise<AuthUserSummary>;

    setupStatus(input: { loopback: boolean }): SetupStatus;
    setup(input: SetupInput, context: { loopback: boolean }): Promise<AuthUserSummary>;

    setupCodeFile: string;
    setupCode(): string;
    clearSetupCode(): boolean;

    createApiKey(input?: string | CreateApiKeyInput): Promise<CreatedApiKey>;
    listApiKeys(): ApiKeySummary[];
    revokeApiKey(id: string): Promise<boolean>;
}
