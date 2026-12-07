import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Scrim, Spacing } from '@/constants/theme';
import type { AudiobookDraft, AudiobookGroupingSong } from '@/domain/library/audiobooks';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import { formatDuration } from '@/utils/format';

export type AudiobookPreviewModalProps = {
  visible: boolean;
  books: readonly AudiobookDraft<AudiobookGroupingSong>[];
  onConfirm: () => void;
  onClose: () => void;
};

/**
 * Vista previa de agrupación antes de crear audiolibros.
 *
 * LÓGICA: muestra exactamente los libros que se crearán con la regla
 * carpeta-primero. Evita sorpresas al seleccionar muchos capítulos y permite
 * cancelar sin tocar SQLite.
 */
export function AudiobookPreviewModal({
  visible,
  books,
  onConfirm,
  onClose,
}: AudiobookPreviewModalProps) {
  if (!visible) {
    return null;
  }
  return <AudiobookPreviewContent books={books} onConfirm={onConfirm} onClose={onClose} />;
}

function AudiobookPreviewContent({
  books,
  onConfirm,
  onClose,
}: Omit<AudiobookPreviewModalProps, 'visible'>) {
  const theme = useTheme();
  const { tr, t } = useTranslation();

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[styles.card, { backgroundColor: theme.backgroundElement }]}
          onPress={(event) => event.stopPropagation()}>
          <ThemedText type="smallBold" style={styles.title}>
            {tr('Crear audiolibros')}
          </ThemedText>

          <ThemedText type="small" themeColor="textSecondary">
            {tr('Se crearán estos libros a partir de la selección. Después podrás editar título, autor, narrador y serie.')}
          </ThemedText>

          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {books.map((book) => (
              <View
                key={book.key}
                style={[styles.book, { backgroundColor: theme.backgroundSelected }]}>
                <View style={styles.bookText}>
                  <ThemedText type="smallBold" numberOfLines={2}>
                    {book.title}
                  </ThemedText>
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                    {book.author}
                  </ThemedText>
                </View>
                <ThemedText type="small" themeColor="textSecondary">
                  {t('chapters', { count: book.chapters.length })} ·{' '}
                  {formatDuration(book.totalDuration)}
                </ThemedText>
              </View>
            ))}
          </ScrollView>

          <View style={styles.actions}>
            <Pressable onPress={onClose} style={styles.button} accessibilityRole="button">
              <ThemedText type="smallBold" themeColor="textSecondary">
                {tr('Cancelar')}
              </ThemedText>
            </Pressable>
            <Pressable
              onPress={onConfirm}
              accessibilityRole="button"
              style={[styles.button, styles.confirm, { backgroundColor: theme.accent }]}>
              <ThemedText type="smallBold" style={{ color: theme.accentText }}>
                {tr('Crear')}
              </ThemedText>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.xl,
    backgroundColor: Scrim,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '80%',
    borderRadius: Radius.large,
    padding: Spacing.xl,
    gap: Spacing.lg,
  },
  title: {
    fontSize: 16,
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    gap: Spacing.sm,
  },
  book: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.lg,
    padding: Spacing.lg,
    borderRadius: Radius.medium,
  },
  bookText: {
    flex: 1,
    gap: Spacing.xs,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: Spacing.sm,
  },
  button: {
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.lg,
    borderRadius: Radius.medium,
  },
  confirm: {
    minWidth: 88,
    alignItems: 'center',
  },
});
