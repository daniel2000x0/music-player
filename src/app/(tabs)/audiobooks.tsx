import { useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';

import { AlphabetChips } from '@/components/alphabet-chips';
import { AudiobookRow } from '@/components/audiobook-row';
import { AudiobookTile } from '@/components/audiobook-tile';
import { EdgeScrollIndicator } from '@/components/edge-scroll-indicator';
import { EmptyState } from '@/components/empty-state';
import { OptionSheet, type Option } from '@/components/option-sheet';
import { RefreshButton } from '@/components/refresh-button';
import { ScreenShell } from '@/components/screen-shell';
import { SkeletonList } from '@/components/skeleton';
import { ViewModePicker } from '@/components/view-mode-picker';
import {
  BottomTabInset,
  MiniPlayerInset,
  Radius,
  ScrollbarEdgeMargin,
  Spacing,
} from '@/constants/theme';
import { getAudiobookPlayback } from '@/domain/library/audiobook-library';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useScrollIndicator } from '@/hooks/use-scroll-indicator';
import { useTheme } from '@/hooks/use-theme';
import { useTranslation } from '@/hooks/use-translation';
import { useViewMode } from '@/hooks/use-view-mode';
import { useLibraryStore } from '@/stores/library.store';
import { usePlayerStore } from '@/stores/player.store';
import type { Audiobook } from '@/types/audiobook';
import type { ViewMode } from '@/types/view-mode';
import { collectInitials, initialKey } from '@/utils/alphabet';
import { getGridMetrics, type GridLayoutOptions } from '@/utils/grid-layout';

// NOTA (i18n): los textos con conteo usan la plantilla `chapters`, que
// aplica el plural correcto en cada idioma mediante Intl.PluralRules.

/**
 * Las portadas de audiolibro necesitan más ancho que un icono musical: en
 * una celda de 80 dp no caben autor, narrador y progreso. Por eso esta
 * pestaña limita las columnas y reparte portadas más grandes.
 */
const AUDIOBOOK_GRID_OPTIONS: Partial<Record<ViewMode, GridLayoutOptions>> = {
  compact: { minColumns: 3, maxColumns: 5, targetTile: 120, maxTile: 180 },
  smallIcons: { minColumns: 2, maxColumns: 4, targetTile: 190, maxTile: 230 },
};

/** Pantalla "Biblioteca de audiolibros": un libro completo por elemento. */
export default function AudiobooksScreen() {
  const theme = useTheme();
  const { tr, t } = useTranslation();
  const { mode } = useViewMode('audiobooks');
  const { width } = useWindowDimensions();
  const scrollIndicator = useScrollIndicator();
  const books = useLibraryStore((state) => state.audiobooks);
  const songs = useLibraryStore((state) => state.songs);
  const hasPermission = useLibraryStore((state) => state.hasPermission);
  const isLoading = useLibraryStore((state) => state.isLoading);
  const isScanning = useLibraryStore((state) => state.isScanning);
  const error = useLibraryStore((state) => state.error);
  const refresh = useLibraryStore((state) => state.refresh);
  const requestAccess = useLibraryStore((state) => state.requestAccess);
  const setAudiobook = useLibraryStore((state) => state.setAudiobook);
  const play = usePlayerStore((state) => state.play);
  const seek = usePlayerStore((state) => state.seek);

  const [query, setQuery] = useState('');
  const [optionsBook, setOptionsBook] = useState<Audiobook | null>(null);

  // Geometría compartida con el resto de pestañas: paddings simétricos y
  // reparto del píxel suelto para que la rejilla no se desplace a un lado.
  const grid = getGridMetrics(mode, width, AUDIOBOOK_GRID_OPTIONS[mode]);

  const bookActions: readonly Option<'remove'>[] = [
    {
      value: 'remove',
      label: tr('Remover de audiolibros'),
      description: tr('Sus capítulos vuelven a aparecer en la pestaña Canciones.'),
      destructive: true,
    },
  ];
  // El filtrado corre sobre el texto "asentado" (ver `useDebouncedValue`).
  const debouncedQuery = useDebouncedValue(query);

  const visibleBooks = useMemo(() => {
    const term = debouncedQuery.trim().toLowerCase();
    if (!term) {
      return books;
    }
    return books.filter((book) => {
      const haystack = `${book.title} ${book.author} ${book.narrator ?? ''} ${
        book.series ?? ''
      }`.toLowerCase();
      return haystack.includes(term);
    });
  }, [books, debouncedQuery]);

  // Resumen de la cabecera: títulos totales y cuántos están en curso.
  const subtitle = useMemo(() => {
    const listening = books.reduce(
      (count, book) =>
        count + (getAudiobookPlayback(book).status === 'in-progress' ? 1 : 0),
      0
    );
    const titles = t('bookTitles', { count: books.length });
    return listening > 0
      ? t('audiobookLibrarySummary', { titles, listening })
      : titles;
  }, [books, t]);

  const handlePlay = useCallback(
    (book: Audiobook) => {
      const playback = getAudiobookPlayback(book);
      // Un libro terminado vuelve a empezar; uno en curso reanuda su capítulo.
      const chapter =
        playback.status === 'completed'
          ? book.chapters[0]
          : playback.resumeChapter ?? book.chapters[0];
      if (!chapter) {
        return;
      }
      play(chapter, book.chapters);
      const saved = book.progress;
      if (saved && !saved.completed && saved.positionSeconds > 0 && saved.songId === chapter.id) {
        seek(Math.min(saved.positionSeconds, Math.max(chapter.duration - 1, 0)));
      }
    },
    [play, seek]
  );
  const keyExtractor = useCallback((book: Audiobook) => String(book.id), []);

  const listRef = useRef<FlatList<Audiobook>>(null);
  // Letra resaltada en el índice A–Z: da feedback tras tocar un chip.
  const [activeLetter, setActiveLetter] = useState<string | null>(null);

  // Letras presentes en los audiolibros visibles, en orden alfabético.
  const availableLetters = useMemo(
    () => collectInitials(visibleBooks.map((book) => book.title)),
    [visibleBooks]
  );

  // Desplaza la lista hasta el primer audiolibro de la letra elegida.
  const scrollToLetter = useCallback(
    (letter: string) => {
      const index = visibleBooks.findIndex((book) => initialKey(book.title) === letter);
      setActiveLetter(letter);

      if (index !== -1) {
        listRef.current?.scrollToIndex({
          index,
          animated: false,
          viewPosition: 0,
        });
      }
    },
    [visibleBooks]
  );

  const header = (
    <View style={styles.header}>
      <View style={styles.toolbar}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={tr('Buscar audiolibros')}
          placeholderTextColor={theme.textSecondary}
          accessibilityLabel={tr('Buscar audiolibros')}
          returnKeyType="search"
          style={[styles.search, { backgroundColor: theme.backgroundElement, color: theme.text }]}
        />
        <ViewModePicker
          tab="audiobooks"
          labels={{
            list: 'Lista de audiolibros',
            compact: 'Catálogo en cuadrícula',
            smallIcons: 'Vista de colección',
          }}
          descriptions={{
            list: 'Una fila por libro con portada, autor, narrador y progreso.',
            compact: 'Cuadrícula densa de portadas.',
            smallIcons: 'Portadas grandes para explorar la colección.',
          }}
          accessibilityHint="Abre las opciones Lista de audiolibros, Catálogo en cuadrícula y Vista de colección"
        />
      </View>
      {/* El índice alfabético solo aplica a la vista de lista. */}
      {mode === 'list' ? (
        <AlphabetChips
          letters={availableLetters}
          onSelect={scrollToLetter}
          itemNoun={tr('audiolibros')}
          activeLetter={activeLetter}
        />
      ) : null}
    </View>
  );

  if (!hasPermission) {
    return (
      <ScreenShell title={tr('Biblioteca de audiolibros')} scroll={false}>
        <EmptyState
          icon="book-outline"
          title={tr('Sin acceso a tu música')}
          message={tr('Concede permiso de audio para detectar audiolibros.')}
          actionLabel={tr('Conceder permiso')}
          onAction={() => void requestAccess()}
        />
      </ScreenShell>
    );
  }

  return (
    <>
      <ScreenShell
        title={tr('Biblioteca de audiolibros')}
        subtitle={subtitle}
        scroll={false}
        action={<RefreshButton />}
        header={header}>
        {isLoading ? (
          <SkeletonList rows={6} />
        ) : error && songs.length === 0 ? (
          <EmptyState
            icon="alert-circle-outline"
            title={tr('No se pudo leer tu música')}
            message={error}
            actionLabel={tr('Reintentar')}
            onAction={() => void refresh()}
          />
        ) : songs.length === 0 ? (
          <EmptyState
            icon="musical-notes-outline"
            title={tr('Tu biblioteca está vacía')}
            message={tr(
              'Agrega archivos de audio al dispositivo y vuelve a escanear para detectar audiolibros.'
            )}
            actionLabel={tr('Escanear de nuevo')}
            onAction={() => void refresh()}
          />
        ) : books.length === 0 ? (
          <EmptyState
            icon="book-outline"
            title={tr('Sin audiolibros')}
            message={tr(
              'Marca canciones desde su menú de opciones o deja que el escaneo detecte contenido largo.'
            )}
          />
        ) : visibleBooks.length === 0 ? (
          <EmptyState
            title={tr('Sin resultados')}
            message={tr('No hay audiolibros que coincidan.')}
          />
        ) : (
          <View style={styles.listFrame}>
            <FlatList
              ref={listRef}
              data={visibleBooks}
              keyExtractor={keyExtractor}
              numColumns={grid.isGrid ? grid.columns : undefined}
              columnWrapperStyle={grid.isGrid ? { columnGap: grid.gap } : undefined}
              key={`${mode}-${grid.columns}`}
              renderItem={({ item }) =>
                mode === 'list' ? (
                  <AudiobookRow
                    book={item}
                    onPlay={handlePlay}
                    onOptions={setOptionsBook}
                  />
                ) : (
                  <AudiobookTile
                    book={item}
                    width={grid.tileWidth}
                    onPlay={handlePlay}
                    onOptions={setOptionsBook}
                  />
                )
              }
              onScrollToIndexFailed={(info) => {
                // Las filas tienen altura variable (título de una o dos líneas).
                // Si la letra queda fuera de la ventana renderizada, saltamos a
                // una posición aproximada; el siguiente toque ya encuentra la fila.
                listRef.current?.scrollToOffset({
                  offset: info.averageItemLength * info.index,
                  animated: false,
                });
              }}
              initialNumToRender={12}
              maxToRenderPerBatch={12}
              windowSize={5}
              keyboardShouldPersistTaps="handled"
              {...scrollIndicator.scrollProps}
              style={styles.flex}
              contentContainerStyle={[
                styles.listContent,
                { paddingLeft: grid.paddingLeft, paddingRight: grid.paddingRight },
                grid.isGrid && { gap: grid.gap, rowGap: Spacing.xl },
              ]}
              refreshControl={
                <RefreshControl
                  refreshing={isScanning}
                  onRefresh={() => void refresh()}
                  tintColor={theme.accent}
                  colors={[theme.accent]}
                />
              }
            />
            <EdgeScrollIndicator {...scrollIndicator.indicatorProps} />
          </View>
        )}
      </ScreenShell>

      <OptionSheet
        visible={optionsBook !== null}
        title={optionsBook?.title ?? tr('Opciones del audiolibro')}
        options={bookActions}
        onSelect={() => {
          if (optionsBook) {
            void setAudiobook(
              optionsBook.chapters.map((chapter) => chapter.id),
              false
            );
          }
        }}
        onClose={() => setOptionsBook(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.sm,
    paddingBottom: Spacing.sm,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  search: {
    flex: 1,
    height: 44,
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.lg,
    fontSize: 15,
  },
  listFrame: {
    flex: 1,
    position: 'relative',
    // El marco llega al borde real para que el indicador propio quede pegado a él.
    marginHorizontal: ScrollbarEdgeMargin,
  },
  flex: {
    flex: 1,
  },
  listContent: {
    paddingBottom: BottomTabInset + MiniPlayerInset,
    // Los paddings horizontales los fija `getGridMetrics` en cada render.
  },
});
