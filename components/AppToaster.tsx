"use client"

import { Toaster } from "sonner"

// One app-wide toaster for sonner's toast(). Top center, below the 60px
// header, in the same colours as the older in-page Toast component.
export default function AppToaster() {
  return (
    <Toaster
      position="top-center"
      offset={{ top: 68 }}
      mobileOffset={{ top: 68, left: 16, right: 16 }}
      visibleToasts={3}
      toastOptions={{
        unstyled: true,
        duration: 4000,
        classNames: {
          toast:
            "w-full flex items-start gap-2 px-4 py-3 rounded-xl border shadow-lg text-sm font-medium bg-white border-gray-200 text-gray-900",
          title: "leading-snug whitespace-pre-line break-words",
          description: "text-xs font-normal opacity-80 whitespace-pre-line break-words",
          icon: "mt-0.5 shrink-0",
          success: "!bg-green-50 !border-green-200 !text-green-900",
          error: "!bg-red-50 !border-red-200 !text-red-900",
          warning: "!bg-yellow-50 !border-yellow-200 !text-yellow-900",
          info: "!bg-blue-50 !border-blue-200 !text-blue-900",
        },
      }}
    />
  )
}
