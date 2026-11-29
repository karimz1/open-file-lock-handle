const en = {
  wait: {
    k_file_action: "Wait for file to become free",
    k_process_action: "Wait for process exit",
    k_port_action: "Wait for port to become free",
    k_file_target: "Selected file or folder",
    k_process_target: "Selected process",
    k_port_target: "Selected port",
    k_file_description:
      "Checks only this path once per second, across all processes. No process is stopped. A final scan checks that it is still free before a follow-up.",
    k_process_description:
      "Checks once per second whether this captured process has exited. Nothing is stopped. Other processes may still be using its files.",
    k_port_description:
      "Checks once per second until no local bindings of this port number remain. No process is stopped.",
    k_enable_timeout: "Set a time limit",
    k_seconds: "Time limit in seconds",
    k_selection_changed:
      "The selection is no longer current or another operation is running. Close this dialog and choose the target again.",
    k_confirm_move:
      "Move this selected target after a final confirming free scan.",
    k_waiting_process: "Waiting for process exit",
    k_process_exited: "The selected process has exited.",
    k_activity: "Selected target wait",
    k_dismiss: "Dismiss wait status",
    k_title: "Wait until free",
    k_action: "Wait until free",
    k_follow_up: "After it becomes free",
    k_notify_only: "Notify only",
    k_reveal: "Reveal in file manager",
    k_move: "Move to a folder and show",
    k_rename: "Rename and show",
    k_destination: "Destination folder",
    k_no_destination: "Choose a folder before starting.",
    k_choose_destination: "Choose folder…",
    k_change_destination: "Change folder…",
    k_new_name: "New name",
    k_name_hint:
      "The original extension is kept unless you type a different one. The file stays in its current folder.",
    k_copy_original_name: "Copy original name",
    k_original_name_copied: "Original name copied.",
    k_final_name: "Resulting name",
    k_extension_kept: "The original extension was kept.",
    k_invalid_name:
      "Enter a different filename without a path, reserved characters, or a device name.",
    k_result_path: "Resulting path",
    k_reveal_after_change:
      "After success, the file manager opens this location and selects the result. Existing items are never replaced.",
    k_confirm_rename:
      "Rename this selected target after a final confirming free scan.",
    k_follow_up_running: "Completing the selected action…",
    k_follow_up_failed: "The follow-up failed.",
    k_moved: "Moved to the selected folder.",
    k_renamed: "Renamed.",
    k_deleted: "Deleted.",
    k_revealed: "Revealed in the file manager.",
    k_reveal_failed:
      "The action succeeded, but the file manager could not open the result.",
    k_notification_failed:
      "The action succeeded, but the desktop notification could not be shown.",
    k_delete: "Delete",
    k_start: "Start waiting",
    k_waiting: "Waiting until the target is free",
    k_free: "The target is free.",
    k_timeout: "Timed out before the target became free.",
    k_held_again:
      "The target is in use again. No follow-up action was performed.",
    k_cancelled: "Waiting cancelled.",
    k_again: "Wait again",
    k_protected_delete:
      "OFLH does not delete drive roots, home folders, or system folders. Choose a file or a folder inside them.",
    k_move_unsupported:
      "This filesystem cannot move or rename without risking replacing an existing item. Nothing was changed.",
    k_move_cross_device:
      "The destination is on another drive or filesystem. OFLH only moves within one filesystem, so nothing was changed.",
    k_move_into_itself:
      "A folder cannot be moved into itself. Choose a different destination.",
    k_notify_free_title: "OFLH: Target is free",
    k_notify_free_body: "No holders of this target remain.",
    k_notify_exit_title: "OFLH: Process exited",
    k_notify_exit_body:
      "The selected process has exited. Other processes may still be using its files.",
    k_notify_moved: "OFLH: Moved",
    k_notify_renamed: "OFLH: Renamed",
    k_notify_deleted: "OFLH: Deleted",
    k_notify_revealed: "OFLH: Revealed in file manager",
    k_confirm_delete:
      "Permanently delete this target after a final free scan. A folder is deleted with everything in it; nothing goes to the trash.",
  },
  matches: {
    k_title: "Matching files",
    k_more: "+{{n}} more",
    k_more_files: "{{n}} more matching files.",
    k_reference_one: "1 reference · access and evidence",
    k_references: "{{n}} references · access and evidence",
    k_more_references:
      "{{n}} additional references. View all matching file usages for details.",
    k_show_all: "View all matching file usages",
    k_show_all_count: "Show all {{n}} matching files",
  },
  sessions: {
    k_user: "User",
    k_session: "Session",
    k_owner: "Owner and session",
    k_session_n: "Session {{id}}",
    k_kind_console: "Console",
    k_kind_rdp: "RDP",
    k_kind_ssh: "SSH",
    k_kind_tty: "Terminal",
    k_kind_x11: "X11",
    k_kind_wayland: "Wayland",
    k_kind_services: "Services",
    k_kind_other: "Other",
    k_state_active: "active",
    k_state_idle: "idle",
    k_state_disconnected: "disconnected",
    k_state_closing: "signing out",
    k_state_other: "unknown state",
    k_since: "since {{time}}",
    k_from: "from {{client}}",
    k_service_account: "Service account",
    k_this_session: "your session",
    k_no_session: "No sign-in session",
    k_send_message: "Send message…",
    k_sign_out: "Sign out user…",
    k_requires_admin: "Requires administrator rights",
    k_requires_root: "Requires root",
    k_requires_admin_hint:
      "Restart OFLH as administrator to use this. OFLH never asks for rights on its own.",
    k_requires_root_hint:
      "Start OFLH with sudo to use this. OFLH never asks for rights on its own.",
    k_message_title: "Send a message to {{user}}",
    k_message_label: "Message",
    k_message_subject: "File or application access request — OFLH",
    k_message_recipient: "To: {{user}}",
    k_message_process: "Application: {{name}} (PID {{pid}})",
    k_message_file: "File: {{path}}",
    k_message_port: "Local port: {{endpoint}} ({{protocol}})",
    k_message_target: "Inspected target: {{path}}",
    k_message_file_reason:
      "OFLH found this application referencing the file in your session. This does not prove that the application owns a lock.",
    k_message_port_reason:
      "OFLH found this application using the local port in your session.",
    k_message_target_reason:
      "OFLH found this application using the target or its contents in your session. An open file does not prove lock ownership.",
    k_message_no_action:
      "Sent using Open File Lock Handle (OFLH). Sending this request does not close any files or applications.",
    k_message_default_note:
      "Could you please save any changes and close the file below if you no longer need it? I need to access it. Thank you.",
    k_message_application_note:
      "Could you please check whether you still need the application listed below? Please save any changes before closing it. Thank you.",
    k_message_port_note:
      "Could you please check whether this application still needs the port below? I need to use it. Please save your work before closing anything. Thank you.",
    k_message_delivery:
      "Windows displays a native message dialog in this user's session. The recipient does not need OFLH. This is a one-way message; Send does not confirm that it was read.",
    k_message_own_session:
      "This is your own session. The message will appear on your desktop.",
    k_message_preview:
      "Recipient preview · file and application context included",
    k_message_length: "{{n}} / 1000 characters, including context.",
    k_message_too_long:
      "The full message is too long. Shorten your note before sending; file paths are never silently shortened.",
    k_message_stale:
      "The inspection or selected file changed. Close this draft and reopen it from the current results.",
    k_message_placeholder:
      "Please save your work, the server restarts at 18:00.",
    k_message_send: "Send",
    k_message_sent: "Message sent to {{user}}.",
    k_sign_out_title: "Sign out {{user}}?",
    k_sign_out_note:
      "Every program in this session closes. Unsaved work of {{user}} will be lost.",
    k_sign_out_button: "Sign out {{user}}",
    k_sign_out_own_session:
      "This is your own session. You will be signed out, and OFLH closes too.",
    k_sign_out_processes: "Programs that will close",
    k_sign_out_done: "{{user}} is being signed out.",
    k_share_title: "Open over the network",
    k_share_summary_one: "1 person has this open over a network share.",
    k_share_summary_many: "{{n}} network opens of this target.",
    k_share_locks: "{{n}} locks",
    k_share_write: "can write",
    k_share_close: "Close open file",
    k_share_close_title: "Close {{path}} for {{user}}?",
    k_share_close_note:
      "{{user}} loses access to the file. Changes they have not saved may be lost.",
    k_share_closed: "Closed the file for {{user}}.",
    k_share_unreadable: "Network opens need administrator rights to read.",
    k_session_changed:
      "The session or file changed since you confirmed. Nothing was done; review it again.",
  },
  about: {
    k_version: "Version",
    k_commit: "Commit",
    k_system: "System",
    k_license: "License",
    k_copied: "Details copied.",
  },
  app: {
    k_installed_version: "Installed version {{version}}",
    k_view_rc_pipeline: "View RC pipeline",
    k_2_right_click_a_process_row_or_open_its_details:
      "2. Right-click a process row (or open its details).",
    k_3_choose: "3. Choose",
    k_actions_for_pid: "Actions for PID",
    k_auto: "Auto",
    k_bound: "BOUND",
    k_built_in_spare_time: "built in spare time",
    k_built_in_spare_time_there_is_no_company_5cd7cc08:
      ", built in spare time. There is no company behind it.",
    k_clear_all: "Clear all",
    k_close_details_panel: "Close details panel",
    k_close_dialog: "Close dialog",
    k_context_actions: "Context actions",
    k_cpu: "CPU",
    k_cpu_max: "CPU max",
    k_cpu_min: "CPU min",
    k_current_process: "Current process",
    k_cwd: "cwd",
    k_desktop: "Desktop",
    k_desktop_operation: "Desktop operation",
    k_details_for: "for",
    k_details_panel: "details panel",
    k_developer_options: "Developer options",
    k_development: "Development",
    k_directory: "directory",
    k_dismiss_error: "Dismiss error",
    k_exact_pid: "Exact PID",
    k_execute: "execute",
    k_file_usage: "File usage",
    k_file_usage_is_not_proof_of_a_lock: "File usage is not proof of a lock.",
    k_windows_resource_users_are_not_proven_lock_owners:
      "Windows resource users are not proven lock owners.",
    k_for: "for",
    k_full_path: "Full path",
    k_open_karim_zouine_website: "Open Karim Zouine’s website",
    k_independent_project_by: "Independent project by",
    k_kernel_lock: "Kernel lock",
    k_know_what_s_using: "Know what’s using",
    k_listen: "LISTEN",
    k_loading: "Loading",
    k_local_address: "Local address",
    k_locked: "locked",
    k_make_oflh_yours: "Make OFLH yours",
    k_mapped: "mapped",
    k_mit_license: "MIT license",
    k_navigate_toggle_selection: "Navigate / toggle selection",
    k_of: "of",
    k_oflh_is_an_independent_project_by: "OFLH is an independent project by",
    k_oflh_reported: "OFLH reported:",
    k_open: "open",
    k_open_cf9b7706: "Open",
    k_open_containing_folder: "Open containing folder",
    k_open_details_panel: "Open details panel",
    k_path: "Path",
    k_pid: "PID",
    k_port: "Port",
    k_preferences: "PREFERENCES",
    k_process: "Process",
    k_process_c2e2d662: "process",
    k_process_name: "Process name",
    k_read: "read",
    k_read_write: "read/write",
    k_reference: "reference",
    k_remove: "Remove",
    k_restart_manager: "restart manager",
    k_native_file_user: "native file user",
    k_results: "results",
    k_reveal_in_file_manager: "Reveal in file manager",
    k_sharing_conflict_delete_denied_reported_9ec719fc:
      "SHARING CONFLICT: delete denied; reported file user, lock owner unverified",
    k_sharing_conflict_owner_unverified: "Sharing conflict · owner unverified",
    k_sharing_conflict_read_denied_reported_f_46f22ec1:
      "SHARING CONFLICT: read denied; reported file user, lock owner unverified",
    k_sharing_conflict_write_denied_reported_5b8637bb:
      "SHARING CONFLICT: write denied; reported file user, lock owner unverified",
    k_shift_for_folder: "Shift for folder",
    k_scope_file_usages: "Showing file usages for {{name}}",
    k_scope_ports: "Showing local ports for {{name}}",
    k_size: "Size",
    k_some_port_entries_could_not_be_inspecte_6356812f:
      "Some port entries could not be inspected (permissions or socket changes).",
    k_apply_theme: "Apply theme",
    k_unknown: "unknown",
    k_unnamed: "(unnamed)",
    k_view_actions_run: "View Actions run",
    k_view_project_on_github: "View project on GitHub",
    k_view_pull_request: "View pull request",
    k_waiting_for_process_exit: "Waiting for process exit…",
    k_what_happened: "## What happened?",
    k_write: "write",
    k_your_files: "your files.",
  },
  docker: {
    k_open_port: "Open published port via HTTP",
    k_inventory:
      "{{running}} running · {{total}} total · {{size}} in writable layers",
    k_container: "Container",
    k_state: "State",
    k_writable: "Writable layer",
    k_action: "Action",
    k_start: "Start container",
    k_confirm_start: "Start {{name}}?",
    k_start_impact:
      "Starting this container may bind its published host ports.",
    k_prune: "Remove stopped containers",
    k_prune_impact:
      "The preview includes {{count}} containers with {{size}} in writable layers. This removes all stopped containers and their writable layers.",
    k_reclaimed: "Docker reclaimed {{size}}.",
    k_loading: "Loading containers…",
    k_empty: "No containers on this Docker Engine.",
    k_running: "Running",
    k_stopped: "Stopped",
    k_created: "Created",
    k_sample: "Measure CPU and RAM",
    k_cpu: "CPU capacity",
    k_totals: "Running containers combined · CPU {{cpu}} · RAM {{memory}}",
    k_partial_stats: "Some containers could not be sampled.",
  },
  common: {
    k_any: "Any",
    k_cancel: "Cancel",
    k_close: "Close",
    k_close_details: "Close details",
    k_details: "Details",
    k_done: "Done",
    k_hide_details: "Hide details",
    k_off: "Off",
    k_open_details: "Open details",
    k_operation_details: "Operation details",
    k_or: "or",
    k_reveal: "Reveal",
    k_unavailable: "(unavailable)",
    k_unavailable_2c9c1f79: "Unavailable",
  },
  diagnostics: {
    k_4_note_the_result_and_any_os_or_file_ma_9ec676ec:
      "4. Note the result and any OS or file-manager dialog.",
    k_an_operation_could_not_complete: "an operation could not complete",
    k_desktop_operation_could_not_complete:
      "Desktop operation could not complete",
    k_diagnostic_details_can_contain_local_pa_5bc47018:
      "Diagnostic details can contain local paths or other private information. Review them before sharing.",
    k_diagnostics: "## Diagnostics",
    k_no_diagnostic_details_available: "No diagnostic details available.",
    k_no_diagnostic_details_were_provided:
      "No diagnostic details were provided.",
    k_oflh_version: "OFLH version:",
    k_open_issue: "Open issue",
    k_operation_could_not_complete: "Operation could not complete",
    k_platform: "Platform:",
    k_please_review_this_draft_and_remove_any_3d3c9702:
      "Please review this draft and remove any private paths or process details before submitting.",
    k_preview_the_operation_error_details_and_667dc1ef:
      "Preview the operation-error details and issue-report flow.",
    k_review_the_draft_and_remove_private_pat_831914fd:
      "Review the draft and remove private paths before submitting.",
    k_show_sample_error: "Show sample error",
    k_steps_to_reproduce: "## Steps to reproduce",
  },
  filters: {
    k_access_relation: "Access / relation",
    k_any_evidence: "Any evidence",
    k_applied_column_filters: "Applied column filters",
    k_apply_filters: "Apply filters",
    k_clear_applied_filters_before_closing:
      "Clear applied filters before closing",
    k_clear_applied_filters_to_close: "Clear applied filters to close",
    k_clear_filters: "Clear filters",
    k_clear_process_filter: "Clear process filter",
    k_close_filters: "Close filters",
    k_column_filters: "Column filters",
    k_cpu_maximum: "CPU maximum (%)",
    k_cpu_minimum: "CPU minimum (%)",
    k_evidence: "Evidence",
    k_evidence_access: "Evidence / access",
    k_evidence_present: "Evidence present",
    k_filters_active: "Filters active",
    k_filters_combine_with_search_unknown_met_4d1f7e8f:
      "Filters combine with search. Unknown metrics do not match numeric bounds.",
    k_lock_evidence_only: "Lock evidence only",
    k_memory_maximum_mib: "Memory maximum (MiB)",
    k_memory_minimum_mib: "Memory minimum (MiB)",
    k_no_observed_evidence: "No observed evidence",
    k_no_rows_match_the_current_filters_clear_0d9d0c2e:
      "No rows match the current filters. Clear a filter to broaden the view.",
    k_oflh_shows_lock_evidence_when_the_opera_adfdf7ef:
      "OFLH shows lock evidence when the operating system provides it.",
    k_open_column_filters: "Open column filters",
    k_search_includes_full_paths_a_shared_fol_1d2d885e:
      "Search includes full paths. A shared folder name can match every row; use the Process name column filter to narrow by name.",
    k_use_valid_non_negative_bounds_minimum_m_0eb65520:
      "Use valid non-negative bounds; minimum must not exceed maximum.",
  },
  history: {
    k_filter_recent_targets: "Filter recent targets",
    k_no_matching_recent_targets: "No matching recent targets",
    k_no_recent_targets: "No recent targets",
    k_processes_file_usages_ports_recent_targets:
      "Processes / File usages / Ports / Docker / Recent targets",
    k_recent_targets: "Recent targets",
    k_reinspect_targets_saved_on_this_device_b58bafd9:
      "Reinspect targets saved on this device, even after reopening OFLH.",
    k_remove_from_recent_targets: "Remove from recent targets",
    k_saved_history: "SAVED HISTORY",
    k_search_recent_targets: "Search recent targets",
  },
  inspection: {
    k_new_window: "New window",
    k_new_window_hint: "Open a separate OFLH window ({{shortcut}})",
    k_this_window: "This window",
    k_open_dropped_target: "Open dropped target",
    k_choose_drop_window:
      "Where would you like to inspect the dropped file or folder?",
    k_drop_window_hint:
      "This window replaces the current inspection. New window keeps it open.",
    k_progress: "Inspection progress",
    k_show_progress: "Show inspection progress",
    k_cancel_inspection: "Cancel inspection",
    k_drag_target_here: "Drag a file or folder here",
    k_drop_another_target:
      "To inspect another target, drop a file or folder here.",
    k_close_inspection: "Close inspection",
    k_close_inspection_hint:
      "Remove the current target, results, and row selection. Recent targets are kept.",
    k_checking_process_references: "Checking process references",
    k_checking_files: "Checking files",
    k_checking_ports: "Checking local ports",
    k_preparing_results: "Preparing results",
    k_reload_paused: "Reloads are paused until this inspection finishes.",
    k_starting_inspection: "Starting inspection…",
    k_files_checked: "{{count}} files checked",
    k_references_checked: "{{count}} references checked",
    k_processes_checked: "{{count}} processes checked",
    k_unknown_total: "The total is unknown while inspection is running.",
    k_progress_unavailable:
      "Progress is temporarily unavailable. Inspection continues.",

    k_1_open_oflh_desktop_and_inspect_a_file_or_folder:
      "1. Open OFLH Desktop and inspect a file or folder.",
    k_a_clear_view_of_files_in_use: "A clear view of files in use.",
    k_choose_a_file_or_folder_to_start_an_inspection:
      "Choose a file or folder to start an inspection.",
    k_choose_file: "Choose file",
    k_choose_folder: "Choose folder",
    k_choose_a_file_to_scan_shortcut: "Choose a file to scan ({{shortcut}})",
    k_choose_a_folder_to_scan_shortcut:
      "Choose a folder to scan ({{shortcut}})",
    k_choose_a_scan_target: "Choose a scan target",
    k_target_selection_help: "Target selection help",
    k_drag_a_file_or_folder_onto_this_window_hint:
      "Drag a file or folder anywhere in this window, or type a path and press Enter.",
    k_release_to_change_the_scan_target: "Release to open the dropped target.",
    k_type_paste_or_drop_a_file_or_folder_path:
      "Enter or paste a file or folder path…",
    k_drop_a_file_or_folder_anywhere_in_this_window:
      "Drop a file or folder anywhere in this window.",
    k_drop_file_or_folder_to_inspect: "Drop file or folder to inspect",
    k_file_inspection: "FILE INSPECTION",
    k_find_out_which_processes_are_using_a_fi_c1cc0eee:
      "Find out which processes are using a file or folder.",
    k_inspect: "Inspect",
    k_inspect_target: "INSPECT TARGET",
    k_inspection_complete: "Inspection complete",
    k_local_ports: "Local ports",
    k_local_ports_903c8be8: "local ports",
    k_network_inspection: "NETWORK INSPECTION",
    k_off_by_default_choose_an_interval_to_re_fb2f1749:
      "Off by default. Choose an interval to repeat the current scan while OFLH is open.",
    k_oflh_will_find_the_processes_referencing_it:
      "OFLH will find the processes referencing it.",
    k_one_target_at_a_time: "One target at a time",
    k_open_file: "Open file",
    k_open_file_folder: "Open file / folder",
    k_open_files_do_not_necessarily_mean_locked_files:
      "Open files do not necessarily mean locked files.",
    k_open_folder: "Open folder",
    k_process_inspection_views: "Process inspection views",
    k_processes_referencing_your_target_and_i_9e70e943:
      "Processes referencing your target and its contents.",
    k_ready_to_inspect: "Ready to inspect",
    k_refresh_target: "Refresh target",
    k_scanning: "Scanning",
    k_some_port_owners_are_unavailable_or_cha_51384a8d:
      "Some port owners are unavailable or changed during scanning; their ports are shown without an actionable PID.",
    k_target_file_or_folder_path: "Target file or folder path",
    k_target_processes_only: "Target processes only",
    k_wait_for_the_current_scan_to_finish_bef_20cd41dd:
      "Wait for the current scan to finish before opening row actions.",
    k_updating_results: "Updating results…",
    k_results_refreshed: "Results refreshed",
    k_result_update_failed: "Could not update results",
    k_background_hint:
      "Previous results remain available while refreshing. Another scan cannot start until this one finishes.",
    k_cancel_refresh: "Cancel automatic refresh",
    k_updating_details:
      "Updating these details. Actions resume when the new snapshot is ready.",
    k_captured_process_missing:
      "This captured process is absent from the latest inspection. It may have exited or stopped matching this target.",
    k_captured_observation:
      "This observation is from the previous inspection. Select a current row to use its file actions.",
  },
  inspector: {
    k_access: "Access",
    k_account: "Account",
    k_close_process_details: "Close process details",
    k_cpu_total_capacity: "CPU · total capacity",
    k_executable: "Executable",
    k_executable_0d5602f9: "executable",
    k_file_observation: "File observation",
    k_find_local_tcp_listeners_bound_udp_sock_7d6edd16:
      "Find local TCP listeners, bound UDP sockets and their captured owners.",
    k_inspect_owner_folder: "Inspect owner folder",
    k_local_tcp_listeners_and_udp_bindings:
      "Local TCP listeners and UDP bindings",
    k_matching_file_usages_selection_applies_56df1d76:
      "Matching file usages; selection applies to processes",
    k_matching_handles: "Matching handles",
    k_matching_handles_are_target_observation_13c2ef67:
      "Matching handles are target observations, not all handles of this process. Local ports include TCP listeners and UDP bindings.",
    k_memory: "Memory",
    k_memory_max: "Memory max",
    k_memory_min: "Memory min",
    k_no_parent_information_available: "No parent information available.",
    k_oldest_captured_parent_current_process_79d8937a:
      "Oldest captured parent → current process. Click a row to select its actions.",
    k_ports_are_local_tcp_listeners_and_bound_2b2ed776:
      "Ports are local TCP listeners and bound UDP sockets, not proof of remote reachability. Permissions and network namespaces limit visibility; the native socket scan does not enumerate container port forwarding.",
    k_process_ancestry: "Process ancestry",
    k_process_details: "Process details",
    k_process_details_2d6f7b50: "PROCESS DETAILS",
    k_processes_using_this_target: "Processes using this target",
    k_resize_process_details: "Resize process details",
    k_scale_text_throughout_the_workspace_inc_945ceeb1:
      "Scale text throughout the workspace, including tables and process details.",
    k_selected_file_full_path: "Selected file · full path",
    k_selected_port: "Selected port",
    k_some_processes_could_not_be_inspected_b_a1aee461:
      "Some processes could not be inspected because access was denied.",
    k_toggle_selected_process_details: "Toggle selected process details",
    k_view_matching_handles: "View matching handles",
    k_view_process_details: "View process details",
    k_working_directory: "Working directory",
  },
  language: {
    k_chinese_simplified: "Chinese (Simplified)",
    k_choose_a_language_or_follow_your_system_setting:
      "Choose a language or follow your system setting.",
    k_english: "English",
    k_german: "German",
    k_language: "Language",
    k_system_default: "System default",
  },
  navigation: {
    k_resize_sidebar: "Resize sidebar",
    k_collapse_sidebar: "Collapse sidebar",
    k_expand_sidebar: "Expand sidebar",
    k_next_previous_workspace: "Next / previous workspace",
    k_ports: "Ports",
    k_processes: "Processes",
    k_processes_da2c4eba: "processes",
    k_settings: "Settings",
    k_star_on_github: "Star on GitHub",
    k_workspace: "Workspace",
    k_workspace_70398828: "WORKSPACE",
  },
  search: {
    k_clear_search: "Clear search",
    k_escape_leaves_search: "Escape leaves search",
    k_search_and_inspection: "Search and inspection",
    k_search_loaded_results: "Search loaded results",
    k_search_names_pids_paths: "Search names, PIDs, paths…",
    k_search_ports_e_g_80_port_8080_tcp:
      "Search ports… e.g. 80, port:8080, tcp",
    k_search_results: "Search results",
    k_search_shortcut_f_or_escape_returns_to_e2053cec:
      "Search ({{shortcut}}+F or /); Escape returns to the workspace",
  },
  selection: {
    k_deselect_all: "Deselect all",
    k_clear_selection: "Clear selection",
    k_clear_selection_and_details: "Clear selection and details",
    k_click_a_row_to_inspect_use_the_panel_bu_1ffc65e8:
      "Click a row to inspect · Use the panel button to close details",
    k_copy: "Copy",
    k_copy_details: "Copy details",
    k_copy_filename: "Copy filename",
    k_copy_local_endpoint: "Copy local endpoint",
    k_copy_name: "Copy name",
    k_copy_path: "Copy path",
    k_copy_pid: "Copy PID",
    k_copy_port: "Copy port",
    k_copy_process_name: "Copy process name",
    k_copy_selected_processes: "Copy selected processes",
    k_error_details_copied: "Error details copied",
    k_filename_copied: "Filename copied",
    k_may_include_processes_outside_this_view:
      "May include processes outside this view",
    k_path_copied: "Path copied",
    k_select_all: "Select all",
    k_select_all_matching_processes: "Select all matching processes",
    k_selected: "selected",
    k_selected_9a976fc2: "Selected",
    k_selection_copied: "Selection copied",
  },
  settings: {
    k_open_window_maximized: "Open window maximized",
    k_open_window_maximized_help:
      "Start OFLH maximized. You can still restore and resize the window. Applies from the next launch.",
    k_window: "Window",
    k_about_oflh: "About OFLH",
    k_appearance: "Appearance",
    k_interface_font_size: "Interface font size",
    k_interface_zoom: "Interface zoom",
    k_keyboard_shortcuts: "Keyboard shortcuts",
    k_reset_to_default: "Reset to default",
    k_scale_the_whole_interface_zoom_help:
      "Scale the whole interface, including icons, buttons and spacing. Useful if you have trouble reading small UI elements.",
    k_zoom_in: "Zoom in",
    k_zoom_in_out_reset: "Zoom in / out / reset",
    k_zoom_out: "Zoom out",
  },
  status: {
    k_last_scan_duration: "Last scan: {{duration}}",
    k_last_completed_scan_duration:
      "Duration of the last successfully completed inspection",
    k_about_automatic_refresh: "About automatic refresh",
    k_automatic_refresh: "Automatic refresh",
    k_automatic_refresh_information: "Automatic refresh information",
    k_automatic_refresh_interval: "Automatic refresh interval",
    k_coverage_notices: "coverage notices",
    k_file_usages: "File usages",
    k_file_usages_d01933d6: "file usages",
    k_file_users: "file users",
    k_file_usage_one: "file usage",
    k_file_user_one: "file user",
    k_port_one: "port",
    k_it_can_help_with_changing_processes_or_f5538b6f:
      "It can help with changing processes or ports. Results may change while you inspect, so manual refresh is often better for a focused check.",
    k_refresh: "Refresh",
    k_refresh_again: "Refresh again",
    k_results_refreshed_exit_checks_use_the_o_d1d684f4:
      "Results refreshed. Exit checks use the original process identity.",
    k_updating_results: "Updating results…",
  },
  support: {
    k_paypal_contribution: "Send a contribution through PayPal.",
    k_continue_to_paypal: "Continue to PayPal",
    k_a_simple_contribution_from_an_individual:
      "a simple contribution from an individual.",
    k_any_wildcards_supported: "Any · wildcards supported",
    k_buy_me_a_coffee: "Buy Me a Coffee",
    k_checkout_is_handled_by_a_separate_service:
      "checkout is handled by a separate service.",
    k_choose_how_to_support_oflh: "Choose how to support OFLH",
    k_continue_to_github_sponsors: "Continue to GitHub Sponsors",
    k_continue_with_buy_me_a_coffee: "Continue with Buy Me a Coffee",
    k_donate: "Donate",
    k_github_sponsors: "GitHub Sponsors",
    k_good_for: "Good for:",
    k_if_oflh_helps_your_work_you_can_support_4c5c07a8:
      "If OFLH helps your work, you can support its ongoing development.",
    k_ongoing_sponsorship_and_company_support:
      "ongoing sponsorship and company support.",
    k_search_runs_over_the_loaded_rust_snapsh_b52f0264:
      "Search runs over the loaded Rust snapshot and supports substrings, wildcards (*) and word-boundary abbreviations. In Ports, bare digits match port fragments; port:8080 matches exactly 8080. Combine port queries with tcp, udp, ipv4, ipv6 or pid:1234. Refresh performs a new system scan.",
    k_sponsorship_uses_github_s_checkout_flow:
      "sponsorship uses GitHub’s checkout flow.",
    k_support_is_optional_choose_the_route_th_7ee2133e:
      "Support is optional. Choose the route that best fits how you would like to help this independent project.",
    k_support_oflh: "Support OFLH",
    k_trade_off: "Trade-off:",
  },
  table: {
    k_no_local_bindings:
      "No local TCP listeners or bound UDP sockets were found. Permissions can limit discovery.",
    k_auto_fit_hint: "Double-click to fit column to contents",
    k_fit_all_columns: "Fit all columns",
    k_fit_all_columns_hint: "Fit all visible columns to every matching row",
    k_columns: "Columns",
    k_deleted: "deleted",
    k_file_was_deleted: "File was deleted",
    k_focus_mode_hint:
      "Focus mode: the sidebar is collapsed and extra panels are hidden. Press {{shortcut}} to restore the full layout.",
    k_loading_results: "Loading results",
    k_maximize_grid: "Maximize grid",
    k_no_matching_local_ports: "No matching local ports",
    k_no_matching_processes: "No matching processes",
    k_no_visible_process_references_this_targ_b434e8b6:
      "No visible process references this target. Permission limits may hide some usage.",
    k_protocol_state: "Protocol / state",
    k_resize_column_column: "Resize {{column}} column",
    k_restore_layout: "Restore layout",
    k_show_in_grid: "SHOW IN GRID",
    k_sort_by: "Sort by",
    k_visible_columns: "Visible columns",
  },
  termination: {
    k_close_unavailable:
      "No window accepted the close request. Review force quit to stop this process.",
    k_impact_critical:
      "Windows needs this process. Ending it can crash your PC.",
    k_impact_service: "A service will probably restart it right away.",
    k_impact_group_service: "Service",
    k_impact_service_restarts: "may restart it",
    k_impact_targets_label: "Affected processes",
    k_impact_windows:
      "{{name}} closes completely, with all {{count}} open windows, such as “{{title}}”.",
    k_impact_children_one: "1 background process keeps running.",
    k_impact_children_other: "{{count}} background processes keep running.",
    k_impact_files_one: "1 more file it has open is released too.",
    k_impact_files_other: "{{count}} more files it has open are released too.",
    k_impact_ports_one: "A connection on 1 network port will drop.",
    k_impact_ports_other: "Connections on {{count}} network ports will drop.",
    k_impact_group_windows: "Windows ({{count}})",
    k_impact_group_children: "Background processes ({{count}})",
    k_impact_group_files: "Files ({{count}})",
    k_impact_group_ports: "Ports ({{count}})",
    k_impact_copy: "Copy {{value}}",
    k_impact_details: "Details",
    k_impact_windows_unavailable: "This system does not expose window titles.",
    k_impact_children_note:
      "They are not terminated and usually keep running. Some may exit together with this process.",
    k_impact_show_all: "Show all {{count}}",
    k_impact_show_less: "Show less",
    k_impact_not_listed: "+{{count}} more not listed",
    k_impact_filter: "Filter list",
    k_impact_filter_placeholder: "Filter…",
    k_impact_filter_count: "{{shown}} of {{total}}",
    k_impact_filter_none: "No matches",
    k_confirm_title_one: "Close {{name}}?",
    k_confirm_title_many: "Close {{count}} processes?",
    k_force_title_one: "Force quit {{name}}?",
    k_force_title_many: "Force quit {{count}} processes?",
    k_confirm_button_one: "Close {{name}}",
    k_confirm_button_many: "Close {{count}} processes",
    k_force_button_one: "Force quit {{name}}",
    k_force_button_many: "Force quit {{count}} processes",
    k_confirm_note_one:
      "OFLH asks the program to close. Unsaved work may be lost.",
    k_confirm_note_many:
      "OFLH asks each program to close. Unsaved work may be lost.",
    k_force_note_one:
      "OFLH stops it immediately, without letting it save. Unsaved work will be lost.",
    k_force_note_many:
      "OFLH stops them immediately, without letting them save. Unsaved work will be lost.",
    k_safety_summary: "How OFLH keeps this safe",
    k_safety_listed:
      "Every selected process is listed, including any hidden by filters.",
    k_safety_identity:
      "Right before sending, OFLH checks each process again, so a reused PID is never hit.",
    k_safety_no_escalation:
      "If a program does not close, OFLH does not force it. Use Force quit for that.",
    k_impact_latest_scan:
      "Based on the latest scan and a process check when this dialog opened.",
    k_check_again: "Check again",
    k_role_parent: "Parent",
    k_app_belongs:
      "Part of {{name}} (PID {{pid}}). Closing it closes the whole app.",
    k_app_helper_only: "Only end the helper process",
    k_app_whole_app: "Close the whole app instead",
    k_app_helper_only_note:
      "The app usually starts a new helper right away, so the file may be held again.",
    k_retry_admin: "Retry with administrator privileges…",
    k_admin_recovery:
      "Permission denied. You can authorize a retry for these original targets. Administrator privileges do not guarantee success.",
    k_admin_confirmation:
      "The operating system will request administrator authorization for each target. The original termination mode is preserved. Cancel stops further requests.",

    k_normal_termination_recovery:
      "Some processes could not be stopped normally. You can use Force Terminate to stop them without cleanup. Unsaved work may be lost.",
    k_force_terminate: "Force terminate…",
    k_force_terminate_parent: "Force terminate parent…",
    k_force_terminate_process: "Force terminate process…",
    k_local_bindings_do_not_prove_external_re_a5cdb1ad:
      "Local bindings do not prove external reachability. Unknown owners cannot be terminated.",
    k_process_changed_or_already_exited_no_te_9b7e90d2:
      "Process changed or already exited. No termination was sent.",
    k_process_exited: "Process exited",
    k_protected_process_or_unavailable_identity:
      "Protected process or unavailable identity.",
    k_request_sent_couldn_t_verify_exit: "Request sent · couldn’t verify exit",
    k_request_sent_still_running_after_1_5_seconds:
      "Request sent · still running after 1.5 seconds",
    k_stopping_a_parent_may_close_its_childre_04c26acd:
      "Stopping a parent may close its children or your session.",
    k_review_docker_stop: "Stop container…",
    k_confirm_docker_stop: "Stop {{name}}?",
    k_docker_stop_impact:
      "This stops the entire container and its services on all published ports.",
    k_stop_docker: "Stop container",
    k_stop_docker_in_manager: "Stop the container in your container manager.",
    k_docker_stopped: "Docker container stopped",
    k_terminate: "Terminate…",
    k_terminate_parent: "Terminate parent…",
    k_terminate_process: "Terminate process…",
    k_termination_request_failed: "Termination request failed",
    k_termination_results: "Termination results",
    k_unknown_cpu_and_memory_stay_unavailable_1ca3b23b:
      "Unknown CPU and memory stay unavailable. Access permissions may hide processes. Normal termination never escalates to force termination. Unsaved work can be lost when stopping a process.",
  },
  themes: {
    k_system_uses_theme: "Follows your device · {{theme}}",
    k_applied_by_system: "Used by System",

    k_themes: "Themes",
    k_bright_and_clear: "Bright and clear",
    k_choose_a_theme_or_follow_your_system:
      "Choose a theme or follow your system.",
    k_choose_your_workspace_theme_preview_it_12e8b92b:
      "Choose your workspace theme. Preview it now; you can change it anytime in Settings.",
    k_colors_from_the_terminal_demo: "Colors from the terminal demo",
    k_follow_your_device: "Follow your device",
    k_graphite_with_blue_accents: "Graphite with blue accents",
    k_light: "Light",
    k_oflh_purple: "OFLH Purple",
    k_rider_dark: "Rider Dark",
    k_rider_inspired_charcoal_with_crisp_contrast:
      "Rider-inspired charcoal with crisp contrast",
    k_system: "System",
    k_vs_code_dark: "VS Code Dark",
  },
  update: {
    k_new_update_available: "New update available",
    k_update_recommendation:
      "Updates can include bug fixes, stability improvements, and new features. I recommend installing the latest version. See the release notes for details.",
    k_install_question:
      "Would you like to install this update? OFLH will restart after installation.",
    k_manual_download:
      "Automatic updates are not available for this Linux package. Visit the download page and download the app again to get the latest version for your operating system.",
    k_go_to_download_page: "Go to download page",
    k_later: "Later",

    k_notification: "An update is available.",
    k_download_update: "Download update",
    k_update_action_failed: "Could not complete the update. Try again.",
    k_a_newer_version_is_available: "A newer version is available.",
    k_check_for_updates: "Check for updates",
    k_checking_for_updates: "Checking for updates…",
    k_download_from_the_releases_page: "Download from the releases page",
    k_downloading_update: "Downloading update…",
    k_install_and_restart: "Install and restart",
    k_installing_update: "Installing update…",
    k_restart_to_finish_installing_the_update:
      "Restart to finish installing the update.",
    k_update_available_version: "Update available: v{{version}}",
    k_update_check_failed: "Could not check for updates",
    k_update_installed_restart_oflh_to_finish:
      "Update installed. Restart OFLH to finish.",
    k_update_not_supported_on_this_package:
      "Automatic updates are not available for this package. Use the releases page instead.",
    k_updates: "Updates",
    k_view_release_notes: "View release notes",
    k_you_re_up_to_date: "You’re up to date.",
  },
} as const;

export default en;
export type MessageKey = import("../i18n/types").MessagePaths<typeof en>;
