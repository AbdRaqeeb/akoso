import markUrl from '../assets/akoso-mark.png';

/** The Akoso mark. Bundled under /assets, so it also shows on the login and setup pages. */
export function Mark({ className = 'size-7' }: { className?: string }) {
    return <img src={markUrl} alt='' aria-hidden className={`${className} shrink-0 select-none`} draggable={false} />;
}
