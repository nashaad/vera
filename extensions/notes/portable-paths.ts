interface PathNode {
    file: boolean;
    children: Map<string, PathNode>;
}

export class PortableFilePaths {
    private readonly root: PathNode = { file: false, children: new Map() };

    add(path: string): boolean {
        const parts = path.normalize("NFC").toLowerCase().split("/");
        let node = this.root;
        for (const part of parts) {
            if (node.file) return false;
            let child = node.children.get(part);
            if (child === undefined) {
                child = { file: false, children: new Map() };
                node.children.set(part, child);
            }
            node = child;
        }
        if (node.file || node.children.size > 0) return false;
        node.file = true;
        return true;
    }
}
