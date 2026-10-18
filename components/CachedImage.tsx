import { Image, type ImageProps } from 'expo-image';
import { memo } from 'react';

export const DEFAULT_BLURHASH = 'LGFFaXYk^6#M@-5c,1J5@[or[Q6.';

type CachedImageProps = ImageProps & {
  uri?: string | null;
  highPriority?: boolean;
};

function CachedImage({
  uri,
  source,
  highPriority,
  placeholder = { blurhash: DEFAULT_BLURHASH },
  cachePolicy = 'memory-disk',
  priority,
  contentFit = 'cover',
  transition = 200,
  recyclingKey,
  ...rest
}: CachedImageProps) {
  const resolvedSource = source ?? (uri ? { uri } : null);
  const resolvedKey =
    recyclingKey ?? (typeof uri === 'string' ? uri : undefined);

  return (
    <Image
      source={resolvedSource}
      placeholder={placeholder}
      cachePolicy={cachePolicy}
      priority={priority ?? (highPriority ? 'high' : 'normal')}
      contentFit={contentFit}
      transition={transition}
      recyclingKey={resolvedKey}
      {...rest}
    />
  );
}

export default memo(CachedImage);
