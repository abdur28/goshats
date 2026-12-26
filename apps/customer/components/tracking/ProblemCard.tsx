import { PROBLEM_STATUS } from "@/lib/problems";
import { formatNaira } from "@/lib/format";
import { listenToMyReport } from "@goshats/firebase";
import type { Dispute, Order } from "@goshats/types";
import { router } from "expo-router";
import { ArrowRight2, Flag } from "iconsax-react-native";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";

/** Same limit as the reportProblem function. */
const REPORT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/** The way to report a problem with an order, or what became of the report. */
export default function ProblemCard({ order }: { order: Order }) {
  const [report, setReport] = useState<Dispute | null>(null);

  useEffect(() => {
    if (!order.hasDispute) return;
    return listenToMyReport(order.id, order.customerId, setReport);
  }, [order.id, order.customerId, order.hasDispute]);

  if (report) {
    const closed = report.status === "resolved" || report.status === "dismissed";
    return (
      <View className="mx-5 mt-4 bg-white rounded-[24px] border border-gray-100 shadow-sm p-5">
        <Text className="font-sans-bold text-[13px] text-gray-700 mb-2">
          Your report
        </Text>
        <Text className="font-sans-medium text-sm text-gray-900">
          {PROBLEM_STATUS[report.status] ?? PROBLEM_STATUS.open}
        </Text>
        {closed && !!report.resolution && (
          <Text className="font-sans text-sm text-gray-500 mt-1 leading-5">
            {report.resolution}
          </Text>
        )}
        {!!report.refundAmountKobo && (
          <Text className="font-sans-medium text-sm text-primary mt-2">
            Refund: {formatNaira(report.refundAmountKobo)}
          </Text>
        )}
      </View>
    );
  }

  const placedAt = order.createdAt?.toMillis?.() ?? 0;
  if (
    order.hasDispute ||
    order.status === "pending" ||
    Date.now() - placedAt > REPORT_WINDOW_MS
  ) {
    return null;
  }

  return (
    <Pressable
      onPress={() =>
        router.push({ pathname: "/report/[id]", params: { id: order.id } } as any)
      }
      accessibilityRole="button"
      className="mx-5 mt-4 mb-4 flex-row items-center bg-white rounded-[24px] border border-gray-100 shadow-sm p-5 active:opacity-80"
    >
      <Flag size={20} color="#EF4444" variant="Bold" />
      <Text className="flex-1 ml-3 font-sans-semibold text-[15px] text-gray-900">
        Report a problem
      </Text>
      <ArrowRight2 size={16} color="#9CA3AF" />
    </Pressable>
  );
}
