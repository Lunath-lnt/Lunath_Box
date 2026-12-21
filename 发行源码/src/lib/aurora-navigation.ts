export function findCurrentAuroraNavItem<T extends { path: string }>(
  items: T[],
  pathname: string,
): T | undefined {
  const normalized =
    pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return items
    .filter((item) => {
      if (item.path === "/") return normalized === "/";
      return normalized === item.path || normalized.startsWith(`${item.path}/`);
    })
    .sort((left, right) => right.path.length - left.path.length)[0];
}
