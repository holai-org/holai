import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import '../i18n.dart';
import '../state/app.dart';

/// Past chats (sessions) of the active house, newest first. Every session is
/// a collapsible block (docs/client.md): the title folds/unfolds the
/// messages inside, tapping opens that chat on the home screen, the trash
/// icon (or a long-press on the tile) deletes it after a modal confirmation.
class HistoryScreen extends StatelessWidget {
  final AppController controller;

  const HistoryScreen({super.key, required this.controller});

  static Future<void> open(BuildContext context, AppController controller) =>
      Navigator.of(context).push(
        MaterialPageRoute<void>(builder: (_) => HistoryScreen(controller: controller)),
      );

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(t('appHistory'))),
      body: ListenableBuilder(
        listenable: controller,
        builder: (context, _) {
          final sessions = controller.sessions;
          if (sessions.isEmpty) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  t('historyEmpty'),
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.grey),
                ),
              ),
            );
          }
          return ListView.builder(
            padding: const EdgeInsets.symmetric(vertical: 8),
            itemCount: sessions.length,
            itemBuilder: (context, i) {
              final session = sessions[i];
              final isActive = session.id == controller.activeSessionId;
              return _SessionTile(
                session: session,
                isActive: isActive,
                onOpen: () => _openOnHome(context, session),
                onDelete: () => _confirmDelete(context, session),
              );
            },
          );
        },
      ),
    );
  }

  /// Shows the chosen chat on the main screen (docs/client.md).
  void _openOnHome(BuildContext context, ChatSession session) {
    controller.openSession(session.id);
    Navigator.of(context).popUntil((route) => route.isFirst);
  }

  Future<void> _confirmDelete(BuildContext context, ChatSession session) async {
    final confirmed = await showShadDialog<bool>(
      context: context,
      builder: (dialogContext) => ShadDialog(
        title: Text(t('deleteChat')),
        description: Text(t('deleteChatBody')),
        actions: [
          ShadButton.ghost(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: Text(t('cancel')),
          ),
          ShadButton.destructive(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text(t('delete')),
          ),
        ],
        actionsAxis: Axis.horizontal,
        child: const SizedBox.shrink(),
      ),
    );
    if (confirmed == true && context.mounted) controller.deleteSession(session.id);
  }
}

/// One collapsible session block: title = first user sentence, the pinned
/// preview of the messages inside; open tap + delete (long-press too).
class _SessionTile extends StatelessWidget {
  final ChatSession session;
  final bool isActive;
  final VoidCallback onOpen;
  final VoidCallback onDelete;

  const _SessionTile({
    required this.session,
    required this.isActive,
    required this.onOpen,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final h = session.startedAt.hour.toString().padLeft(2, '0');
    final m = session.startedAt.minute.toString().padLeft(2, '0');
    final subtitle =
        '${session.startedAt.day}.${session.startedAt.month}.${session.startedAt.year} '
        '$h:$m · ${session.turns.length}';
    return GestureDetector(
      onLongPress: onDelete,
      child: Card(
        margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
        color: isActive ? scheme.primaryContainer : null,
        child: ExpansionTile(
        // title tap opens the chat on the home screen (docs/client.md)
        tilePadding: const EdgeInsets.symmetric(horizontal: 12),
        childrenPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        maintainState: false,
        title: GestureDetector(
          onTap: onOpen,
          child: Text(session.title, maxLines: 1, overflow: TextOverflow.ellipsis),
        ),
        subtitle: Text(subtitle, style: const TextStyle(fontSize: 11)),
        leading: Icon(
          Icons.chat_bubble_outline,
          color: isActive ? scheme.primary : scheme.outline,
        ),
        // trash with the same modal confirmation as a long-press (docs)
        trailing: IconButton(
          icon: Icon(Icons.delete_outline, size: 20, color: scheme.outline),
          tooltip: t('delete'),
          onPressed: onDelete,
        ),
        children: [
          for (final turn in session.turns.take(30))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    turn.kind == 'notify'
                        ? Icons.notifications_active_outlined
                        : turn.mine
                            ? Icons.person_outline
                            : Icons.home_outlined,
                    size: 14,
                    color: scheme.outline,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      turn.text,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 13),
                    ),
                  ),
                ],
              ),
            ),
        ],
        ),
      ),
    );
  }
}
