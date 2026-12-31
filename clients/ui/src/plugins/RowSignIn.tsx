interface RowSignInProps {
    readonly name: string;
    readonly onSignIn: () => void;
}

export function RowSignIn({ name, onSignIn }: RowSignInProps) {
    return (
        <button type="button" className="ghost-btn plugin-row-sign-in" aria-label={`Sign in to ${name}`} data-row-sign-in onClick={onSignIn}>
            Sign in
        </button>
    );
}
