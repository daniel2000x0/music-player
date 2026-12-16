import { Image, type ImageProps } from 'expo-image';
import { View, useWindowDimensions } from 'react-native';

import { getThemeLogo } from '@/constants/theme-catalog';
import { useTheme } from '@/hooks/use-theme';
import { useSettingsStore } from '@/stores/settings.store';

/**
 * Pantalla de carga interna: se muestra mientras se hidratan la biblioteca y
 * la sesión de reproducción. El splash nativo solo puede elegir entre claro y
 * oscuro según el sistema, antes de leer SQLite; esta vista usa el tema ya
 * guardado, incluidas las familias de superhéroes.
 */
export function ThemedSplash() {
  const theme = useSettingsStore((state) => state.theme);
  const palette = useTheme();
  const { width, height } = useWindowDimensions();
  const size = Math.min(width * 0.6, height * 0.4, 240);

  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: palette.background,
      }}>
      <Image
        source={getThemeLogo(theme) as ImageProps['source']}
        style={{ width: size, height: size }}
        contentFit="contain"
      />
    </View>
  );
}
