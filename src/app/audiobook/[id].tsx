import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Artwork } from '@/components/artwork';
import { BackButton } from '@/components/back-button';
import { EmptyState } from '@/components/empty-state';
import { OptionSheet, type Option } from '@/components/option-sheet';
import { PlaylistPicker } from '@/components/playlist-picker';
import { ScreenShell } from '@/components/screen-shell';
import { SongDeleteSheet, type DeleteChoice } from '@/components/song-delete-sheet';
import { SongEditModal } from '@/components/song-edit-modal';
import { SongList } from '@/components/song-list';
import { TextPromptModal } from '@/components/text-prompt-modal';
import { ThemedText } from '@/components/themed-text';
import { MinTouchTarget, Radius, Spacing } from '@/constants/theme';
import { useSongLibraryActions } from '@/hooks/use-song-library-actions';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useLibraryStore } from '@/stores/library.store';
import { usePlayerStore } from '@/stores/player.store';
import type { LiteralKey } from '@/i18n';
import type { Song } from '@/types/song';
import { formatLongDuration } from '@/utils/format';

type BookAction = 'editTitle' | 'editAuthor' | 'editNarrator' | 'editSeries' | 'remove';
type SongAction = 'playlist' | 'edit' | 'delete';
type BookField = 'title' | 'author' | 'narrator' | 'series';

const FIELD_PROMPT: Record<
  BookField,
  { titleKey: LiteralKey; placeholderKey: LiteralKey; confirmKey: LiteralKey }
> = {
  title: {
    titleKey: 'Editar título',
    placeholderKey: 'Título del audiolibro',
    confirmKey: 'Guardar',
  },
  author: {
    titleKey: 'Editar autor',
    placeholderKey: 'Autor del audiolibro',
    confirmKey: 'Guardar',
  },
  narrator: {
    titleKey: 'Editar narrador',
    placeholderKey: 'Narrador (opcional)',
    confirmKey: 'Guardar',
  },
  series: {
    titleKey: 'Editar serie',
    placeholderKey: 'Serie (opcional)',
    confirmKey: 'Guardar',
  },
};

/**
 * Detalle de audiolibro. Reutiliza la lista de canciones y el reproductor:
 * un libro solo agrupa capítulos que siguen siendo pistas normales.
 */
export default function AudiobookDetailScreen() {
  const theme = useTheme();
  const { tr, language } = useTranslation();
  const params = useLocalSearchParams<{ id?: string }>();
  const audiobookId = Number(params.id);

  const book = useLibraryStore((state) =>
    state.audiobooks.find((item) => item.id === audiobookId)
  );
  const isLoading = useLibraryStore((state) => state.isLoading);
  const error = useLibraryStore((state) => state.error);
  const refresh = useLibraryStore((state) => state.refresh);
  const setAudiobook = useLibraryStore((state) => state.setAudiobook);
  const updateAudiobookMetadata = useLibraryStore((state) => state.updateAudiobookMetadata);
  const play = usePlayerStore((state) => state.play);
  const seek = usePlayerStore((state) => state.seek);

  const [menuVisible, setMenuVisible] = useState(false);
  const [field, setField] = useState<BookField | null>(null);
  const [menuSong, setMenuSong] = useState<Song | null>(null);
  const [pickerSong, setPickerSong] = useState<Song | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);

  const {
    editSong,
    deleteTarget,
    requestEdit,
    confirmEdit,
    cancelEdit,
    requestDelete,
    confirmDelete,
    cancelDelete,
  } = useSongLibraryActions();

  const chapters = useMemo(() => book?.chapters ?? [], [book]);

  const bookActions: readonly Option<BookAction>[] = useMemo(
    () => [
      { value: 'editTitle', label: tr('Editar título') },
      { value: 'editAuthor', label: tr('Editar autor') },
      { value: 'editNarrator', label: tr('Editar narrador') },
      { value: 'editSeries', label: tr('Editar serie') },
      {
        value: 'remove',
        label: tr('Remover de audiolibros'),
        description: tr('Sus capítulos vuelven a aparecer en la pestaña Canciones.'),
        destructive: true,
      },
    ],
    [tr]
  );

  const songActions: readonly Option<SongAction>[] = useMemo(
    () => [
      {
        value: 'playlist',
        label: tr('Agregar a playlist'),
        description: tr('Incluye este capítulo en una playlist existente o nueva.'),
      },
      {
        value: 'edit',
        label: tr('Editar información'),
        description: tr('Corrige el título, el artista o el álbum solo en esta app.'),
      },
      {
        value: 'delete',
        label: tr('Eliminar'),
        description: tr('Quítala de la biblioteca o bórrala del dispositivo.'),
        destructive: true,
      },
    ],
    [tr]
  );

  const handlePlay = useCallback(
    (resume: boolean) => {
      if (!book || chapters.length === 0) {
        return;
      }
      const saved = resume ? book.progress : null;
      const chapter =
        (saved?.songId != null
          ? chapters.find((item) => item.id === saved.songId)
          : undefined) ?? chapters[0];
      play(chapter, chapters);
      if (saved && saved.positionSeconds > 0 && saved.songId === chapter.id) {
        seek(Math.min(saved.positionSeconds, Math.max(chapter.duration - 1, 0)));
      }
    },
    [book, chapters, play, seek]
  );

  const handleBookAction = useCallback(
    (action: BookAction) => {
      setMenuVisible(false);
      if (!book) {
        return;
      }
      if (action === 'remove') {
        void setAudiobook(
          book.chapters.map((chapter) => chapter.id),
          false
        ).then(() => router.back());
        return;
      }
      setField(action === 'editTitle' ? 'title' : action === 'editAuthor' ? 'author' : action === 'editNarrator' ? 'narrator' : 'series');
    },
    [book, setAudiobook]
  );

  const handleSongAction = useCallback(
    (action: SongAction) => {
      const song = menuSong;
      setMenuSong(null);
      if (!song) {
        return;
      }
      if (action === 'playlist') {
        setPickerSong(song);
        setPickerVisible(true);
      } else if (action === 'edit') {
        requestEdit(song);
      } else {
        requestDelete(song);
      }
    },
    [menuSong, requestDelete, requestEdit]
  );

  const handleFieldConfirm = useCallback(
    (value: string) => {
      if (!book || !field) {
        return;
      }
      const trimmed = value.trim();
      // El título y el autor son obligatorios; narrador y serie se pueden
      // vaciar para quitarlos del libro.
      if ((field === 'title' || field === 'author') && trimmed.length === 0) {
        return;
      }
      const next =
        field === 'narrator' || field === 'series'
          ? trimmed.length > 0
            ? trimmed
            : null
          : trimmed;
      void updateAudiobookMetadata(book.id, { [field]: next });
    },
    [book, field, updateAudiobookMetadata]
  );

  const handleConfirmDelete = useCallback(
    async (choice: DeleteChoice) => {
      await confirmDelete(choice);
    },
    [confirmDelete]
  );

  const back = <BackButton onPress={() => router.back()} />;

  if (isLoading && !book) {
    return (
      <ScreenShell title={tr('Audiolibro')} scroll={false} leading={back}>
        <EmptyState title={tr('Cargando…')} message={tr('Preparando tu biblioteca.')} />
      </ScreenShell>
    );
  }

  if (error && !book) {
    return (
      <ScreenShell title={tr('Audiolibro')} scroll={false} leading={back}>
        <EmptyState
          icon="alert-circle-outline"
          title={tr('No se pudo leer tu biblioteca')}
          message={error}
          actionLabel={tr('Reintentar')}
          onAction={() => void refresh()}
        />
      </ScreenShell>
    );
  }

  if (!book) {
    return (
      <ScreenShell title={tr('Audiolibro')} leading={back}>
        <EmptyState
          title={tr('Audiolibro no encontrado')}
          message={tr('Puede que ya no esté en tu biblioteca.')}
        />
      </ScreenShell>
    );
  }

  const hasProgress =
    book.progress !== null &&
    !book.progress.completed &&
    book.progress.songId !== null &&
    book.progress.positionSeconds > 2 &&
    chapters.some((chapter) => chapter.id === book.progress?.songId);

  return (
    <>
      <ScreenShell
        title={book.title}
        subtitle={`${book.author} · ${formatLongDuration(book.totalDuration, language)}`}
        scroll={false}
        leading={back}
        action={
          <Pressable
            onPress={() => setMenuVisible(true)}
            hitSlop={11}
            style={styles.headerAction}
            accessibilityRole="button"
            accessibilityLabel={tr('Opciones del audiolibro')}>
            <Ionicons name="ellipsis-horizontal" size={22} color={theme.text} />
          </Pressable>
        }>
        <SongList
          songs={chapters}
          onMore={setMenuSong}
          ListHeaderComponent={
            <View style={styles.hero}>
              <Artwork uri={book.artwork} size={160} radius={Radius.large} />
              <View style={styles.heroInfo}>
                {book.series ? (
                  <ThemedText type="small" themeColor="textSecondary">
                    {book.series}
                  </ThemedText>
                ) : null}
                {book.narrator ? (
                  <ThemedText type="small" themeColor="textSecondary">
                    {tr('Narrado por')} {book.narrator}
                  </ThemedText>
                ) : null}
                <ThemedText type="small" themeColor="textSecondary">
                  {formatLongDuration(book.totalDuration, language)} ·{' '}
                  {tr('capítulos')} {chapters.length}
                </ThemedText>
                <Pressable
                  onPress={() => handlePlay(hasProgress)}
                  style={[styles.playButton, { backgroundColor: theme.accent }]}
                  accessibilityRole="button"
                  accessibilityLabel={tr(
                    hasProgress ? 'Continuar audiolibro' : 'Reproducir audiolibro'
                  )}>
                  <Ionicons name="play" size={18} color={theme.accentText} />
                  <ThemedText type="smallBold" style={{ color: theme.accentText }}>
                    {tr(hasProgress ? 'Continuar' : 'Reproducir todo')}
                  </ThemedText>
                </Pressable>
              </View>
            </View>
          }
          ListEmptyComponent={
            <EmptyState
              title={tr('Sin capítulos')}
              message={tr('Este audiolibro no tiene capítulos disponibles.')}
            />
          }
        />
      </ScreenShell>

      <OptionSheet
        visible={menuVisible}
        title={book.title}
        options={bookActions}
        onSelect={handleBookAction}
        onClose={() => setMenuVisible(false)}
      />

      <OptionSheet
        visible={menuSong !== null}
        title={menuSong?.title ?? tr('Opciones de capítulo')}
        options={songActions}
        onSelect={handleSongAction}
        onClose={() => setMenuSong(null)}
      />

      <PlaylistPicker
        visible={pickerVisible}
        song={pickerSong}
        onClose={() => setPickerVisible(false)}
      />

      <TextPromptModal
        visible={field !== null}
        title={tr(field ? FIELD_PROMPT[field].titleKey : 'Editar audiolibro')}
        placeholder={tr(field ? FIELD_PROMPT[field].placeholderKey : 'Valor')}
        initialValue={field === 'title' ? book.title : field === 'author' ? book.author : field === 'narrator' ? book.narrator ?? '' : book.series ?? ''}
        confirmLabel={tr('Guardar')}
        allowEmpty={field === 'narrator' || field === 'series'}
        onConfirm={handleFieldConfirm}
        onClose={() => setField(null)}
      />

      <SongEditModal
        visible={editSong !== null}
        initialValues={{
          title: editSong?.title ?? '',
          artist: editSong?.artist ?? '',
          album: editSong?.album ?? '',
        }}
        onConfirm={confirmEdit}
        onClose={cancelEdit}
      />

      <SongDeleteSheet
        visible={deleteTarget !== null}
        title={deleteTarget?.title ?? tr('Eliminar')}
        onSelect={handleConfirmDelete}
        onClose={cancelDelete}
      />
    </>
  );
}

const styles = StyleSheet.create({
  hero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.lg,
    paddingVertical: Spacing.sm,
  },
  heroInfo: {
    flex: 1,
    gap: Spacing.lg,
  },
  playButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    justifyContent: 'center',
    minHeight: MinTouchTarget,
    gap: Spacing.xs,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.lg,
    borderRadius: Radius.pill,
  },
  headerAction: {
    padding: Spacing.xs,
  },
});
