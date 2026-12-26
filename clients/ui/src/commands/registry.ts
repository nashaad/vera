export interface Command {
    readonly id: string;
    readonly title: string;
    // Set on commands that do nothing without arguments, so the palette leaves them out.
    readonly needsArgs?: true;
    // A command the palette leaves out even though it runs without arguments.
    readonly paletteHidden?: true;
    readonly paletteSearchOnly?: true;
    readonly paletteSearchText?: string;
    run(args?: unknown): void;
}

// Every layout action is a command, so menus, shortcuts and a later palette share one entry.
export class CommandRegistry {
    private readonly held: () => boolean;

    // `held` is true while an open question keeps commands from moving or closing what it asks about.
    constructor(held: () => boolean = () => false) {
        this.held = held;
    }

    private readonly commands = new Map<string, Command>();
    private hidden: ReadonlySet<string> = new Set();

    register(command: Command): () => void {
        if (this.commands.has(command.id)) throw new Error(`Command ${command.id} is already registered.`);
        this.commands.set(command.id, command);
        return () => {
            if (this.commands.get(command.id) === command) this.commands.delete(command.id);
        };
    }

    has(id: string): boolean {
        return this.commands.has(id);
    }

    // Hidden commands leave `list`, which the palette reads. They still run through `execute`, so a
    // failure path such as the host banner's "Run doctor" works whatever is hidden.
    setHidden(ids: ReadonlySet<string>): void {
        this.hidden = ids;
    }

    isHidden(id: string): boolean {
        return this.hidden.has(id);
    }

    list(): readonly Command[] {
        return [...this.commands.values()].filter((command) => !this.hidden.has(command.id));
    }

    // False when no such command exists, so a caller can tell a stale menu from a no-op.
    execute(id: string, args?: unknown): boolean {
        const command = this.commands.get(id);
        if (command === undefined) return false;
        // A held command counts as handled, so its key does nothing else either.
        if (this.held()) return true;
        command.run(args);
        return true;
    }
}
