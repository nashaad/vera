export const arcOperationNames = [
    "list_tasks", "get_task", "create_task", "update_task", "archive_task",
    "list_queue", "is_queued", "enqueue_task", "dequeue_task", "move_queue_task", "move_queue_task_to",
    "list_todos", "get_todo", "create_todo", "update_todo", "archive_todo",
    "list_projects", "get_project", "create_project", "update_project", "archive_project",
    "list_epics", "get_epic", "create_epic", "update_epic", "archive_epic", "unarchive_epic", "epic_progress",
    "list_ready", "list_task_details", "resolve_task_ref", "record_session", "list_task_sessions", "get_recent_task_session", "import", "export", "status", "set_place",
    "transition_task", "add_dependency", "remove_dependency", "list_dependencies", "list_dependents",
    "add_comment", "list_comments", "list_body_versions", "get_body_version", "list_events", "get_event_tail",
    "create_saved_filter", "get_saved_filter", "update_saved_filter", "list_saved_filters", "delete_saved_filter",
    "count_tasks", "count_todos", "count_projects", "project_progress",
    "put_image", "get_image",
    "get_health", "save_health_report", "set_health_mark", "clear_health_mark", "ask_health",
] as const;
