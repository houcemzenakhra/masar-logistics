import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/i18n.dart';
import '../../core/theme.dart';
import '../../shared/widgets.dart';

/// The courier's pay this month so far, cash held against the limit, and paid months.
final earningsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) async {
  return ref.read(apiProvider).get('/courier/earnings');
});

int _i(Object? v) => (v as num?)?.toInt() ?? 0;

class EarningsScreen extends ConsumerWidget {
  const EarningsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final data = ref.watch(earningsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(tr('My earnings'))),
      body: data.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(child: Text(e is ApiException ? e.message : tr('Could not load. Pull to try again.'))),
        data: (d) {
          final s = Map<String, dynamic>.from(d['sheet'] as Map);
          final r = Map<String, dynamic>.from(d['rates'] as Map);
          final far = Map<String, dynamic>.from(s['far'] as Map? ?? const {});
          final success = s['success'] as num?;
          final threshold = _i(r['bonusThreshold']);
          final cash = _i(d['cash']);
          final limit = _i(d['cashLimit']);
          final history = (d['history'] as List? ?? const []).cast<Map>();
          return RefreshIndicator(
            onRefresh: () => ref.refresh(earningsProvider.future),
            child: ListView(padding: const EdgeInsets.all(16), children: [
              CardBox(
                color: MasarColors.navy,
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(tr('This month so far'), style: const TextStyle(color: Colors.white70, fontSize: 13)),
                  const SizedBox(height: 4),
                  Text('${money(_i(s['total']))} ${tr('DZD')}', style: const TextStyle(color: Colors.white, fontSize: 30, fontWeight: FontWeight.w700, fontFeatures: [FontFeature.tabularFigures()])),
                  const SizedBox(height: 4),
                  Text(s['paid'] == true ? tr('Paid') : tr('Paid at the end of the month'), style: const TextStyle(color: Colors.white70, fontSize: 13)),
                ]),
              ),
              const SizedBox(height: 12),
              Row(children: [
                Expanded(child: StatTile(value: '${_i(s['deliveries'])}', label: tr('Delivered'))),
                const SizedBox(width: 10),
                Expanded(child: StatTile(value: '${_i(s['pickups'])}', label: tr('Picked up'))),
                const SizedBox(width: 10),
                Expanded(child: StatTile(value: success == null ? '—' : '$success%', label: tr('Success'), color: success != null && success >= threshold ? MasarColors.ok : null)),
              ]),
              if (_i(r['bonus']) > 0) ...[
                const SizedBox(height: 12),
                CardBox(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(
                      _i(s['bonus']) > 0 ? tr('Bonus earned: {x} DZD', {'x': money(_i(s['bonus']))}) : tr('Deliver {y}% of your parcels to earn {x} DZD more', {'x': money(_i(r['bonus'])), 'y': threshold}),
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 8),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(value: threshold == 0 ? 1 : ((success ?? 0) / threshold).clamp(0, 1).toDouble(), minHeight: 6, color: MasarColors.ok, backgroundColor: MasarColors.line),
                    ),
                  ]),
                ),
              ],
              if (limit > 0) ...[
                const SizedBox(height: 12),
                CardBox(
                  color: cash >= limit ? MasarColors.dangerSoft : null,
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(tr('Cash you hold: {x} of {y} DZD', {'x': money(cash), 'y': money(limit)}), style: const TextStyle(fontWeight: FontWeight.w600)),
                    const SizedBox(height: 8),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(value: (cash / limit).clamp(0, 1).toDouble(), minHeight: 6, color: cash >= limit ? MasarColors.danger : cash >= limit * 0.8 ? MasarColors.warn : MasarColors.ok, backgroundColor: MasarColors.line),
                    ),
                    const SizedBox(height: 6),
                    Text(cash >= limit ? tr('Hand in your cash at the hub: no new cash deliveries until then.') : tr('Over this amount you get no new cash deliveries until you hand it in.'), style: const TextStyle(color: MasarColors.ink2, fontSize: 13)),
                  ]),
                ),
              ],
              SectionTitle(tr('How it adds up')),
              CardBox(
                child: Column(children: [
                  InfoRow(tr('Deliveries × {x} DZD', {'x': money(_i(r['perDelivery']))}), money(_i(s['deliveries']) * _i(r['perDelivery']))),
                  InfoRow(tr('Pickups × {x} DZD', {'x': money(_i(r['perPickup']))}), money(_i(s['pickups']) * _i(r['perPickup']))),
                  if (_i(far['highlands']) > 0) InfoRow(tr('Highlands extra × {x} DZD', {'x': money(_i(r['extraHighlands']))}), money(_i(far['highlands']) * _i(r['extraHighlands']))),
                  if (_i(far['south']) > 0) InfoRow(tr('South extra × {x} DZD', {'x': money(_i(r['extraSouth']))}), money(_i(far['south']) * _i(r['extraSouth']))),
                  InfoRow(tr('Success bonus'), money(_i(s['bonus']))),
                  if (_i(s['deductions']) > 0) InfoRow(tr('Cash shortfalls taken from pay'), '−${money(_i(s['deductions']))}', valueStyle: const TextStyle(color: MasarColors.danger, fontWeight: FontWeight.w600)),
                  InfoRow(tr('Total to pay'), '${money(_i(s['total']))} ${tr('DZD')}', valueStyle: const TextStyle(fontWeight: FontWeight.w700)),
                ]),
              ),
              if (history.isNotEmpty) ...[
                SectionTitle(tr('Paid months')),
                CardBox(
                  child: Column(children: [
                    for (final h in history) InfoRow('${h['month']} · ${tr('{n} delivered', {'n': _i(h['deliveries'])})}', '${money(_i(h['total']))} ${tr('DZD')}'),
                  ]),
                ),
              ],
            ]),
          );
        },
      ),
    );
  }
}
