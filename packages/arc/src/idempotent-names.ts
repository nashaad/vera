import type { ArcOperationName } from "./operations.ts";

export const WRITE_NAMES = [
    "create_task", "update_task", "archive_task", "enqueue_task", "dequeue_task", "move_queue_task", "move_queue_task_to",
    "create_todo", "update_todo", "archive_todo",
    "create_project", "update_project", "archive_project",
    "create_epic", "update_epic", "archive_epic", "unarchive_epic",
    "transition_task", "add_comment", "add_dependency", "remove_dependency",
    "create_saved_filter", "update_saved_filter", "delete_saved_filter",
] as const satisfies readonly ArcOperationName[];
