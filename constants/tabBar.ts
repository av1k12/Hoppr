/**
 * Content height of the overlay tab bar in app/(tabs)/_layout.tsx.
 * The bar itself adds the bottom safe-area inset on top of this
 * (HopprTabBar), so anything reserving space for the bar — screen bottom
 * padding, the Order step footer, BottomSheet bottomInset — must add
 * insets.bottom to TAB_BAR_HEIGHT too.
 */
export const TAB_BAR_HEIGHT = 84;
