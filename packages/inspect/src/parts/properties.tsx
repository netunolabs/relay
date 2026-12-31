import {
  PropertyList,
  type PropertyListItem,
} from "@/components/ui/app/property-list"

export const properties = (items: PropertyListItem[]) => (
  <PropertyList
    items={items}
    getCopyLabel={(label) => `Copy: ${label}`}
    copiedLabel="Copied"
    className="gap-y-1 [&_dd]:justify-start [&_dd]:text-left"
  />
)
